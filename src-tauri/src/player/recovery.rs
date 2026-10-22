use std::time::Duration;

#[derive(Clone, Copy, Debug, Default)]
pub struct Sample {
    pub state: i32,
    pub time: i64,
    pub width: u32,
    pub height: u32,
    pub video_frames: Option<i32>,
    pub audio_buffers: Option<i32>,
}

#[derive(Debug, PartialEq)]
pub enum Decision {
    Status(&'static str),
    Recover,
    Reopen,
}

pub struct Monitor {
    pub paused: bool,
    pub has_video: bool,
    pub attempts: u32,
    pub retry_at: Option<Duration>,
    previous: Sample,
    last_output: Duration,
    healthy_since: Option<Duration>,
    had_output: bool,
}

impl Monitor {
    pub fn new(now: Duration) -> Self {
        Self {
            paused: false,
            has_video: false,
            attempts: 0,
            retry_at: None,
            previous: Sample::default(),
            last_output: now,
            healthy_since: None,
            had_output: false,
        }
    }

    pub fn opened(&mut self, now: Duration) {
        self.retry_at = None;
        self.has_video = false;
        self.had_output = false;
        self.previous = Sample::default();
        self.last_output = now;
        self.healthy_since = None;
    }

    pub fn set_paused(&mut self, paused: bool, now: Duration) {
        self.paused = paused;
        self.last_output = now;
        self.healthy_since = None;
        if !paused && self.retry_at.is_some() {
            self.retry_at = Some(now);
        }
    }

    pub fn failed(&mut self, now: Duration) {
        let delay = [1, 2, 4, 8, 15, 30][(self.attempts as usize).min(5)];
        self.attempts = self.attempts.saturating_add(1);
        self.retry_at = Some(now + Duration::from_secs(delay));
        self.healthy_since = None;
    }

    pub fn tick(&mut self, sample: Sample, now: Duration) -> Decision {
        if self.paused {
            return Decision::Status("paused");
        }
        if let Some(deadline) = self.retry_at {
            return if now >= deadline {
                Decision::Reopen
            } else {
                Decision::Status("reconnecting")
            };
        }
        let video_moved = sample
            .video_frames
            .is_some_and(|count| count > 0 && Some(count) != self.previous.video_frames);
        let audio_moved = sample
            .audio_buffers
            .is_some_and(|count| count > 0 && Some(count) != self.previous.audio_buffers);
        // Timestamps may move backwards at HLS discontinuities and advertisements.
        let fallback = sample.video_frames.is_none()
            && sample.audio_buffers.is_none()
            && sample.state == 3
            && sample.time != self.previous.time
            && sample.time >= 0;
        self.has_video |= video_moved || (fallback && sample.width > 0 && sample.height > 0);
        if video_moved || audio_moved || fallback {
            self.last_output = now;
            self.had_output = true;
            let healthy_since = self.healthy_since.get_or_insert(now);
            if now.saturating_sub(*healthy_since) >= Duration::from_secs(20) {
                self.attempts = 0;
            }
        } else if now.saturating_sub(self.last_output) > Duration::from_secs(3) {
            self.healthy_since = None;
        }
        self.previous = sample;
        if matches!(sample.state, 6 | 7) {
            return Decision::Recover;
        }
        let stalled_for = now.saturating_sub(self.last_output);
        let timeout = if self.had_output { 20 } else { 40 };
        if stalled_for >= Duration::from_secs(timeout)
            || (sample.state == 4 && stalled_for >= Duration::from_secs(5))
        {
            return Decision::Recover;
        }
        if self.had_output && stalled_for < Duration::from_secs(3) {
            // Audio-only advertisements and decoder changes must retain the native surface.
            Decision::Status("playing")
        } else if self.had_output || sample.state == 2 {
            Decision::Status("buffering")
        } else {
            Decision::Status("connecting")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn at(seconds: u64) -> Duration {
        Duration::from_secs(seconds)
    }
    fn video(frames: i32) -> Sample {
        Sample {
            state: 3,
            width: 1920,
            height: 1080,
            video_frames: Some(frames),
            audio_buffers: Some(frames),
            ..Sample::default()
        }
    }
    #[test]
    fn retries_an_ended_stream_with_bounded_backoff() {
        let mut monitor = Monitor::new(at(0));
        assert_eq!(
            monitor.tick(
                Sample {
                    state: 6,
                    ..Sample::default()
                },
                at(1)
            ),
            Decision::Recover
        );
        for expected in [1, 2, 4, 8, 15, 30, 30, 30] {
            monitor.failed(at(10));
            assert_eq!(monitor.retry_at, Some(at(10 + expected)));
            assert_eq!(
                monitor.tick(video(0), at(10)),
                Decision::Status("reconnecting")
            );
            assert_eq!(monitor.tick(video(0), at(10 + expected)), Decision::Reopen);
            monitor.opened(at(10 + expected));
        }
    }
    #[test]
    fn detects_frozen_output_even_when_vlc_reports_playing_and_time_advances() {
        let mut monitor = Monitor::new(at(0));
        assert_eq!(monitor.tick(video(10), at(1)), Decision::Status("playing"));
        assert_eq!(
            monitor.tick(
                Sample {
                    time: 50_000,
                    ..video(10)
                },
                at(21)
            ),
            Decision::Recover
        );
    }
    #[test]
    fn intentional_pause_never_reconnects_but_unexpected_pause_does() {
        let mut monitor = Monitor::new(at(0));
        monitor.tick(video(10), at(1));
        let paused = Sample {
            state: 4,
            ..video(10)
        };
        assert_eq!(monitor.tick(paused, at(6)), Decision::Recover);
        monitor.set_paused(true, at(6));
        assert_eq!(monitor.tick(paused, at(600)), Decision::Status("paused"));
        monitor.failed(at(600));
        assert_eq!(monitor.tick(paused, at(999)), Decision::Status("paused"));
        monitor.set_paused(false, at(999));
        assert_eq!(monitor.tick(paused, at(999)), Decision::Reopen);
    }
    #[test]
    fn audio_advertisements_and_timestamp_resets_do_not_interrupt_video() {
        let mut monitor = Monitor::new(at(0));
        monitor.tick(video(10), at(1));
        for second in 2..100 {
            let ad = Sample {
                state: 2,
                time: 0,
                width: 0,
                height: 0,
                video_frames: Some(10),
                audio_buffers: Some(second),
            };
            assert_eq!(
                monitor.tick(ad, at(second as u64)),
                Decision::Status("playing")
            );
            assert!(monitor.has_video);
        }
        assert_eq!(
            monitor.tick(video(11), at(100)),
            Decision::Status("playing")
        );
    }
    #[test]
    fn successful_recovery_resets_backoff_only_after_stable_output() {
        let mut monitor = Monitor::new(at(0));
        monitor.failed(at(0));
        monitor.opened(at(1));
        monitor.tick(video(1), at(2));
        assert_eq!(monitor.attempts, 1);
        for second in 3..=22 {
            monitor.tick(video(second), at(second as u64));
        }
        assert_eq!(monitor.attempts, 0);
    }
}
