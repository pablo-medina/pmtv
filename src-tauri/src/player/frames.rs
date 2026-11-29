//! Linux video output through libVLC video callbacks.
//!
//! libVLC 3 can only embed its own output in an X11 window. On Linux, PMTV
//! instead asks libVLC to decode into memory and paints the newest picture in
//! a GTK widget, which works the same on Wayland and X11. Frames stay in native
//! memory and never cross JavaScript IPC.

use std::{
    ffi::{c_char, c_uint, c_void},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
};

/// Upper bound for a decoded picture (8K UHD) to keep buffer sizes sane.
const MAX_DIMENSION: u32 = 8192;
const BYTES_PER_PIXEL: u32 = 4;

/// One XRGB picture in native byte order (VLC `RV32`, Cairo `RGB24`).
#[derive(Default)]
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub stride: u32,
    pub data: Vec<u8>,
}

impl Frame {
    fn allocate(width: u32, height: u32) -> Self {
        let stride = width * BYTES_PER_PIXEL;
        Self {
            width,
            height,
            stride,
            data: vec![0; stride as usize * height as usize],
        }
    }
    pub fn is_empty(&self) -> bool {
        self.width == 0 || self.height == 0 || self.data.is_empty()
    }
}

/// Shared between the libVLC output threads (writers) and the GTK UI thread (reader).
pub struct Store {
    /// The newest complete picture, read by the UI thread.
    front: Mutex<Frame>,
    /// The picture libVLC is currently decoding into.
    back: Mutex<Frame>,
    /// Sample aspect ratio packed as `num << 32 | den`; 0 means unknown/square.
    sar: AtomicU64,
    /// Set while a redraw request is queued on the UI thread, to avoid flooding it.
    pending: AtomicBool,
    notify: Box<dyn Fn() + Send + Sync>,
}

impl Store {
    pub fn new(notify: impl Fn() + Send + Sync + 'static) -> Self {
        Self {
            front: Mutex::new(Frame::default()),
            back: Mutex::new(Frame::default()),
            sar: AtomicU64::new(0),
            pending: AtomicBool::new(false),
            notify: Box::new(notify),
        }
    }

    /// Runs `paint` with the newest picture and its sample aspect ratio on the UI thread.
    pub fn with_front<R>(&self, paint: impl FnOnce(&mut Frame, (u32, u32)) -> R) -> R {
        self.pending.store(false, Ordering::Release);
        let sar = self.sar();
        match self.front.lock() {
            Ok(mut frame) => paint(&mut frame, sar),
            Err(poisoned) => paint(&mut poisoned.into_inner(), sar),
        }
    }

    pub fn sar_known(&self) -> bool {
        self.sar.load(Ordering::Acquire) != 0
    }

    pub fn sar(&self) -> (u32, u32) {
        let packed = self.sar.load(Ordering::Acquire);
        let (num, den) = ((packed >> 32) as u32, packed as u32);
        if num == 0 || den == 0 {
            (1, 1)
        } else {
            (num, den)
        }
    }

    /// Called from the playback worker once libVLC reports the selected video track.
    pub fn set_sar(&self, num: u32, den: u32) {
        let packed = if num == 0 || den == 0 {
            0
        } else {
            (u64::from(num) << 32) | u64::from(den)
        };
        if self.sar.swap(packed, Ordering::AcqRel) != packed {
            self.request_redraw();
        }
    }

    fn request_redraw(&self) {
        if !self.pending.swap(true, Ordering::AcqRel) {
            (self.notify)();
        }
    }

    fn configure(&self, width: u32, height: u32) -> Option<(u32, u32)> {
        if width == 0 || height == 0 || width > MAX_DIMENSION || height > MAX_DIMENSION {
            return None;
        }
        *self.back.lock().ok()? = Frame::allocate(width, height);
        Some((width * BYTES_PER_PIXEL, height))
    }

    fn back_pointer(&self) -> *mut c_void {
        match self.back.lock() {
            Ok(mut frame) => frame.data.as_mut_ptr().cast(),
            Err(_) => std::ptr::null_mut(),
        }
    }

    /// Publishes the finished back buffer and reuses the previous front buffer when possible.
    fn present(&self) {
        let (Ok(mut back), Ok(mut front)) = (self.back.lock(), self.front.lock()) else {
            return;
        };
        std::mem::swap(&mut *back, &mut *front);
        if back.width != front.width || back.height != front.height {
            *back = Frame::allocate(front.width, front.height);
        }
        drop(front);
        drop(back);
        self.request_redraw();
    }

    /// The video output closed (stop, channel change or reconnect): show black.
    fn clear(&self) {
        if let Ok(mut front) = self.front.lock() {
            *front = Frame::default();
        }
        if let Ok(mut back) = self.back.lock() {
            *back = Frame::default();
        }
        self.sar.store(0, Ordering::Release);
        self.request_redraw();
    }
}

/// Largest rectangle with the picture's display aspect ratio centered inside the target.
pub fn fit(
    frame_width: u32,
    frame_height: u32,
    sar: (u32, u32),
    target_width: f64,
    target_height: f64,
) -> Option<(f64, f64, f64, f64)> {
    if frame_width == 0
        || frame_height == 0
        || sar.0 == 0
        || sar.1 == 0
        || target_width <= 0.0
        || target_height <= 0.0
    {
        return None;
    }
    let aspect =
        f64::from(frame_width) * f64::from(sar.0) / (f64::from(frame_height) * f64::from(sar.1));
    let (width, height) = if target_width / target_height > aspect {
        (target_height * aspect, target_height)
    } else {
        (target_width, target_width / aspect)
    };
    Some((
        (target_width - width) / 2.0,
        (target_height - height) / 2.0,
        width,
        height,
    ))
}

// libVLC video callbacks. `opaque` is a `*const Store` kept alive by the engine.

pub unsafe extern "C" fn setup(
    opaque: *mut *mut c_void,
    chroma: *mut c_char,
    width: *mut c_uint,
    height: *mut c_uint,
    pitches: *mut c_uint,
    lines: *mut c_uint,
) -> c_uint {
    let store = &*(*opaque as *const Store);
    let Some((pitch, rows)) = store.configure(*width, *height) else {
        return 0;
    };
    std::ptr::copy_nonoverlapping(c"RV32".as_ptr(), chroma, 4);
    *pitches = pitch;
    *lines = rows;
    1
}

pub unsafe extern "C" fn cleanup(opaque: *mut c_void) {
    (*(opaque as *const Store)).clear();
}

pub unsafe extern "C" fn lock(opaque: *mut c_void, planes: *mut *mut c_void) -> *mut c_void {
    *planes = (*(opaque as *const Store)).back_pointer();
    std::ptr::null_mut()
}

pub unsafe extern "C" fn unlock(
    _opaque: *mut c_void,
    _picture: *mut c_void,
    _planes: *const *mut c_void,
) {
}

pub unsafe extern "C" fn display(opaque: *mut c_void, _picture: *mut c_void) {
    (*(opaque as *const Store)).present();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{atomic::AtomicUsize, Arc};

    #[test]
    fn letterboxes_using_the_display_aspect_ratio() {
        assert_eq!(
            fit(1920, 1080, (1, 1), 1000.0, 1000.0),
            Some((0.0, 218.75, 1000.0, 562.5))
        );
        // Anamorphic 16:9 PAL: 720x576 with a 64:45 sample aspect ratio.
        let (x, _, width, height) = fit(720, 576, (64, 45), 1600.0, 900.0).unwrap();
        assert!((width / height - 16.0 / 9.0).abs() < 1e-9);
        assert!(x.abs() < 1e-9);
        assert_eq!(fit(0, 1080, (1, 1), 100.0, 100.0), None);
        assert_eq!(fit(1920, 1080, (1, 1), 0.0, 100.0), None);
    }

    #[test]
    fn publishes_frames_and_coalesces_redraw_requests() {
        let redraws = Arc::new(AtomicUsize::new(0));
        let counter = redraws.clone();
        let store = Store::new(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        });
        assert_eq!(store.configure(4, 2), Some((16, 2)));
        assert_eq!(store.configure(0, 2), None);
        assert_eq!(store.configure(MAX_DIMENSION + 1, 2), None);
        store.configure(4, 2);
        unsafe { *(store.back_pointer() as *mut u8) = 7 };
        store.present();
        store.present();
        assert_eq!(redraws.load(Ordering::SeqCst), 1);
        store.with_front(|frame, sar| {
            assert_eq!((frame.width, frame.height, frame.stride), (4, 2, 16));
            assert_eq!(sar, (1, 1));
        });
        store.present();
        assert_eq!(redraws.load(Ordering::SeqCst), 2);
        store.with_front(|frame, _| assert_eq!(frame.data[0], 7));
        store.clear();
        store.with_front(|frame, _| assert!(frame.is_empty()));
    }
}
