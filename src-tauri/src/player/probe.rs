use super::{
    diagnostics::{redact, Diagnostic},
    PlayRequest,
};
use std::time::Duration;
use tauri_plugin_http::reqwest;

pub async fn diagnose(client: &reqwest::Client, request: &PlayRequest) -> Option<Diagnostic> {
    let mut url = crate::playlist::http_url(&request.url).ok()?;
    for stage in ["source", "variant", "segment"] {
        let mut fetch = client.get(url.clone()).timeout(Duration::from_secs(12));
        if let Some(agent) = &request.user_agent {
            fetch = fetch.header(reqwest::header::USER_AGENT, agent);
        }
        if let Some(referer) = &request.referer {
            fetch = fetch.header(reqwest::header::REFERER, referer);
        }
        let response = fetch.send().await;
        let mut response = match response {
            Ok(response) => response,
            Err(error) => {
                let details = redact(&format!("{error:?}"));
                let kind = if details.to_lowercase().contains("certificate")
                    || details.to_lowercase().contains("tls")
                {
                    "tls"
                } else if error.is_timeout() {
                    "timeout"
                } else {
                    "connection"
                };
                let mut diagnostic = Diagnostic::new(kind, format!("Cannot fetch the {stage}"));
                diagnostic.details = vec![format!("Stage: {stage}"), details];
                return Some(diagnostic);
            }
        };
        let endpoint = redact(response.url().as_str());
        let status = response.status();
        if !status.is_success() {
            let mut diagnostic = Diagnostic::new(
                "http",
                format!("The {stage} server returned HTTP {}", status.as_u16()),
            );
            diagnostic.http_status = Some(status.as_u16());
            diagnostic.details = vec![format!("Stage: {stage}"), format!("Endpoint: {endpoint}")];
            return Some(diagnostic);
        }
        if stage == "segment" {
            return None;
        }
        let base = response.url().clone();
        let mut bytes = Vec::new();
        while let Ok(Some(chunk)) = response.chunk().await {
            let count = chunk.len().min(128 * 1024 - bytes.len());
            bytes.extend_from_slice(&chunk[..count]);
            if bytes.len() >= 128 * 1024 {
                break;
            }
        }
        let text = String::from_utf8_lossy(&bytes);
        if !text
            .trim_start_matches(['\u{feff}', '\n', '\r', ' '])
            .starts_with("#EXTM3U")
        {
            return None;
        }
        let next = text
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty() && !line.starts_with('#'))?;
        url = base.join(next).ok()?;
        crate::playlist::http_url(url.as_str()).ok()?;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
        time::Instant,
    };

    fn fixture(responses: Vec<(u16, &'static str)>) -> (String, thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!(
            "http://{}/source.m3u8?token=private",
            listener.local_addr().unwrap()
        );
        let worker = thread::spawn(move || {
            for (status, body) in responses {
                let deadline = Instant::now() + Duration::from_secs(3);
                loop {
                    if let Ok((mut stream, _)) = listener.accept() {
                        stream
                            .set_read_timeout(Some(Duration::from_secs(1)))
                            .unwrap();
                        let mut bytes = [0; 4096];
                        let _ = stream.read(&mut bytes);
                        let response = format!("HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                        let _ = stream.write_all(response.as_bytes());
                        break;
                    }
                    assert!(
                        Instant::now() < deadline,
                        "The diagnostic probe did not fetch the expected resource"
                    );
                    thread::sleep(Duration::from_millis(5));
                }
            }
        });
        (url, worker)
    }
    fn request(url: String) -> PlayRequest {
        PlayRequest {
            session_id: "probe".into(),
            url,
            user_agent: None,
            referer: None,
            volume: 0.8,
            muted: true,
        }
    }

    #[test]
    fn identifies_http_errors_without_exposing_source_tokens() {
        let (url, server) = fixture(vec![(403, "Forbidden")]);
        let error =
            tauri::async_runtime::block_on(diagnose(&reqwest::Client::new(), &request(url)))
                .unwrap();
        server.join().unwrap();
        assert_eq!(error.kind, "http");
        assert_eq!(error.http_status, Some(403));
        assert!(error
            .details
            .iter()
            .all(|detail| !detail.contains("private")));
    }
    #[test]
    fn reports_errors_inside_a_relative_variant_playlist() {
        let (url, server) = fixture(vec![
            (
                200,
                "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nvariant.m3u8\n",
            ),
            (404, "Not found"),
        ]);
        let error =
            tauri::async_runtime::block_on(diagnose(&reqwest::Client::new(), &request(url)))
                .unwrap();
        server.join().unwrap();
        assert_eq!(error.http_status, Some(404));
        assert!(error.details.contains(&"Stage: variant".into()));
    }
}
