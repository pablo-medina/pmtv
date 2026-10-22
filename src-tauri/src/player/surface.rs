use super::diagnostics::Diagnostic;
use serde::Deserialize;
use tauri::WebviewWindow;

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub visible: bool,
}

impl Bounds {
    pub fn validate(&self) -> Result<(), String> {
        if [self.x, self.y, self.width, self.height]
            .iter()
            .any(|value| !value.is_finite() || value.abs() > 32768.0)
            || self.width < 0.0
            || self.height < 0.0
        {
            return Err("Invalid native video bounds".into());
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
pub struct Surface {
    pub drawable: usize,
    pub object: usize,
}

// Create, resize and destroy are always called on the platform UI thread.
#[cfg(windows)]
mod platform {
    use super::*;
    use std::ptr;
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    pub fn create(window: &WebviewWindow) -> Result<Surface, Diagnostic> {
        let parent = window
            .hwnd()
            .map_err(|e| Diagnostic::new("surface", e.to_string()))?;
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_NOACTIVATE,
                class.as_ptr(),
                ptr::null(),
                WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN | 4,
                0,
                0,
                1,
                1,
                parent.0,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null(),
            )
        };
        if hwnd.is_null() {
            return Err(Diagnostic::new(
                "surface",
                std::io::Error::last_os_error().to_string(),
            ));
        }
        Ok(Surface {
            drawable: hwnd as usize,
            object: hwnd as usize,
        })
    }
    pub fn update(surface: Surface, bounds: Bounds, _window: &WebviewWindow) {
        let hwnd = surface.object as *mut std::ffi::c_void;
        unsafe {
            if bounds.visible && bounds.width >= 1.0 && bounds.height >= 1.0 {
                SetWindowPos(
                    hwnd,
                    HWND_TOP,
                    bounds.x.round() as i32,
                    bounds.y.round() as i32,
                    bounds.width.round() as i32,
                    bounds.height.round() as i32,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            } else {
                ShowWindow(hwnd, SW_HIDE);
            }
        }
    }
    pub fn destroy(surface: Surface) {
        unsafe {
            DestroyWindow(surface.object as *mut std::ffi::c_void);
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use objc2::{rc::Retained, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSView, NSWindow, NSWindowOrderingMode};
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    struct View {
        view: Retained<NSView>,
    }
    pub fn create(window: &WebviewWindow) -> Result<Surface, Diagnostic> {
        let mtm = MainThreadMarker::new().ok_or_else(|| {
            Diagnostic::new(
                "surface",
                "Native video creation must run on the main thread",
            )
        })?;
        let raw = window
            .ns_window()
            .map_err(|e| Diagnostic::new("surface", e.to_string()))?;
        unsafe {
            let parent = &*(raw as *const NSWindow);
            let content = parent
                .contentView()
                .ok_or_else(|| Diagnostic::new("surface", "The window has no content view"))?;
            let view = NSView::initWithFrame(
                NSView::alloc(mtm),
                NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1.0, 1.0)),
            );
            content.addSubview_positioned_relativeTo(&view, NSWindowOrderingMode::Above, None);
            view.setHidden(true);
            let drawable = Retained::as_ptr(&view) as usize;
            Ok(Surface {
                drawable,
                object: Box::into_raw(Box::new(View { view })) as usize,
            })
        }
    }
    pub fn update(surface: Surface, bounds: Bounds, window: &WebviewWindow) {
        unsafe {
            let object = &*(surface.object as *const View);
            let scale = window.scale_factor().unwrap_or(1.0);
            let parent_height = object
                .view
                .superview()
                .map(|view| view.bounds().size.height)
                .unwrap_or_default();
            object.view.setFrame(NSRect::new(
                NSPoint::new(
                    bounds.x / scale,
                    parent_height - (bounds.y + bounds.height) / scale,
                ),
                NSSize::new(bounds.width / scale, bounds.height / scale),
            ));
            object.view.setHidden(!bounds.visible);
        }
    }
    pub fn destroy(surface: Surface) {
        unsafe {
            let object = Box::from_raw(surface.object as *mut View);
            object.view.removeFromSuperview();
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use gtk::{glib::translate::ToGlibPtr, prelude::*};
    struct View {
        fixed: gtk::Fixed,
        area: gtk::DrawingArea,
    }
    #[link(name = "gdk-3")]
    extern "C" {
        fn gdk_x11_window_get_xid(window: *mut std::ffi::c_void) -> std::ffi::c_ulong;
    }
    pub fn create(window: &WebviewWindow) -> Result<Surface, Diagnostic> {
        let owner: &tauri::Window = window.as_ref();
        let vbox = owner
            .default_vbox()
            .map_err(|e| Diagnostic::new("surface", e.to_string()))?;
        let display = gtk::gdk::Display::default()
            .ok_or_else(|| Diagnostic::new("surface", "No GDK display is available"))?;
        if !display.type_().name().contains("X11") {
            return Err(Diagnostic::new("surface", "libVLC 3 native embedding requires X11/XWayland. Start PMTV with GDK_BACKEND=x11 on a Wayland desktop"));
        }
        let content = vbox
            .children()
            .last()
            .cloned()
            .ok_or_else(|| Diagnostic::new("surface", "The window has no webview"))?;
        vbox.remove(&content);
        let overlay = gtk::Overlay::new();
        overlay.add(&content);
        let fixed = gtk::Fixed::new();
        overlay.add_overlay(&fixed);
        let area = gtk::DrawingArea::new();
        area.set_size_request(1, 1);
        fixed.put(&area, 0, 0);
        vbox.pack_start(&overlay, true, true, 0);
        overlay.show_all();
        area.realize();
        let gdk_window = area.window().ok_or_else(|| {
            Diagnostic::new("surface", "Cannot create the native X11 video window")
        })?;
        let raw: *mut gtk::gdk::ffi::GdkWindow = gdk_window.to_glib_none().0;
        let xid = unsafe { gdk_x11_window_get_xid(raw.cast()) };
        area.hide();
        Ok(Surface {
            drawable: xid as usize,
            object: Box::into_raw(Box::new(View { fixed, area })) as usize,
        })
    }
    pub fn update(surface: Surface, bounds: Bounds, window: &WebviewWindow) {
        let object = unsafe { &*(surface.object as *const View) };
        let scale = window.scale_factor().unwrap_or(1.0);
        object.fixed.move_(
            &object.area,
            (bounds.x / scale).round() as i32,
            (bounds.y / scale).round() as i32,
        );
        object.area.set_size_request(
            (bounds.width / scale).round() as i32,
            (bounds.height / scale).round() as i32,
        );
        object.area.set_visible(bounds.visible);
    }
    pub fn destroy(surface: Surface) {
        unsafe {
            let object = Box::from_raw(surface.object as *mut View);
            object.fixed.remove(&object.area);
        }
    }
}

pub use platform::{create, destroy, update};

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_non_finite_negative_and_excessive_video_bounds() {
        assert!(Bounds {
            width: 1920.0,
            height: 1080.0,
            visible: true,
            ..Bounds::default()
        }
        .validate()
        .is_ok());
        assert!(Bounds {
            x: f64::NAN,
            ..Bounds::default()
        }
        .validate()
        .is_err());
        assert!(Bounds {
            width: -1.0,
            ..Bounds::default()
        }
        .validate()
        .is_err());
        assert!(Bounds {
            height: 100000.0,
            ..Bounds::default()
        }
        .validate()
        .is_err());
    }
}
