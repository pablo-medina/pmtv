use serde::Serialize;
use std::collections::VecDeque;
use std::ffi::{c_char, c_int, c_void, CStr};
use std::sync::Mutex;

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub kind: String,
    pub message: String,
    pub http_status: Option<u16>,
    pub details: Vec<String>,
}

impl Diagnostic {
    pub fn new(kind: &str, message: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            message: message.into(),
            http_status: None,
            details: vec![],
        }
    }
}

pub struct LogBuffer(pub Mutex<VecDeque<String>>);

impl LogBuffer {
    pub fn new() -> Self {
        Self(Mutex::new(VecDeque::with_capacity(24)))
    }
    pub fn clear(&self) {
        if let Ok(mut logs) = self.0.lock() {
            logs.clear();
        }
    }
    pub fn diagnostic(&self) -> Diagnostic {
        let details: Vec<String> = self
            .0
            .lock()
            .map(|logs| logs.iter().cloned().collect())
            .unwrap_or_default();
        classify(&details)
    }
}

pub fn redact(message: &str) -> String {
    message
        .split_whitespace()
        .map(|word| {
            if let Some(index) = word.find("http") {
                let prefix = &word[..index];
                if let Ok(mut url) = tauri_plugin_http::reqwest::Url::parse(&word[index..]) {
                    url.set_query(None);
                    url.set_fragment(None);
                    let _ = url.set_username("");
                    let _ = url.set_password(None);
                    return format!("{prefix}{url}");
                }
            }
            word.to_string()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn classify(details: &[String]) -> Diagnostic {
    let text = details.join(" ").to_lowercase();
    let http_status = [400, 401, 403, 404, 408, 410, 429, 500, 502, 503, 504]
        .into_iter()
        .find(|status| {
            text.contains(&format!("http {status}"))
                || text.contains(&format!("http/1.1 {status}"))
                || text.contains(&format!("http/1.0 {status}"))
                || text.contains(&format!("error: {status}"))
                || text.contains(&format!("error {status}"))
        });
    let kind = if http_status.is_some() {
        "http"
    } else if ["certificate", "tls handshake", "ssl handshake"]
        .iter()
        .any(|word| text.contains(word))
    {
        "tls"
    } else if [
        "connection failed",
        "connection refused",
        "cannot resolve",
        "host not found",
        "network is unreachable",
        "timed out",
        "connection timed",
    ]
    .iter()
    .any(|word| text.contains(word))
    {
        "connection"
    } else if [
        "codec not supported",
        "unsupported codec",
        "no suitable decoder",
        "could not open codec",
        "cannot start codec",
        "failed to create decoder",
        "cannot decode",
    ]
    .iter()
    .any(|word| text.contains(word))
    {
        "codec"
    } else if [
        "cannot demux",
        "no suitable demux",
        "unrecognized format",
        "cannot peek",
        "unrecognized file format",
    ]
    .iter()
    .any(|word| text.contains(word))
    {
        "format"
    } else {
        "playback"
    };
    Diagnostic {
        kind: kind.into(),
        message: if let Some(status) = http_status {
            format!("The stream server returned HTTP {status}")
        } else {
            "The native player could not play this stream".into()
        },
        http_status,
        details: details.to_vec(),
    }
}

// The instance retains this opaque Box until log_unset has drained all callbacks.
#[no_mangle]
pub unsafe extern "C" fn pmtv_vlc_log_message(
    opaque: *mut c_void,
    _level: c_int,
    message: *const c_char,
) {
    if opaque.is_null() || message.is_null() {
        return;
    }
    let buffer = &*(opaque as *const LogBuffer);
    let text = redact(&CStr::from_ptr(message).to_string_lossy());
    if let Ok(mut logs) = buffer.0.lock() {
        if logs.len() == 24 {
            logs.pop_front();
        }
        logs.push_back(text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguishes_server_errors_from_missing_decoders() {
        let error = classify(&["HTTP/1.1 403 Forbidden".into()]);
        assert_eq!(error.kind, "http");
        assert_eq!(error.http_status, Some(403));
        assert_eq!(
            classify(&["no suitable decoder module".into()]).kind,
            "codec"
        );
        assert_eq!(
            classify(&["connection failed: Connection refused".into()]).kind,
            "connection"
        );
        assert_eq!(classify(&["TLS handshake failure".into()]).kind, "tls");
        assert_eq!(classify(&[]).kind, "playback");
    }
    #[test]
    fn removes_tokens_and_credentials_from_diagnostics() {
        let text =
            redact("cannot open https://user:secret@example.com/live.m3u8?token=secret#fragment");
        assert_eq!(text, "cannot open https://example.com/live.m3u8");
    }
}
