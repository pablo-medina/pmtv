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
    use super::super::frames::{self, Store};
    use super::*;
    use gtk::{cairo, glib, prelude::*};
    use std::{cell::RefCell, sync::Arc};

    // Video is painted by GTK from libVLC callbacks, so it works on Wayland and X11 alike.
    struct View {
        fixed: gtk::Fixed,
        area: gtk::DrawingArea,
        osd: RefCell<Option<gtk::Widget>>,
    }

    fn view(surface: Surface) -> &'static View {
        unsafe { &*(surface.object as *const View) }
    }

    pub fn create(window: &WebviewWindow) -> Result<Surface, Diagnostic> {
        let vbox = window
            .default_vbox()
            .map_err(|e| Diagnostic::new("surface", e.to_string()))?;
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
        // Pointer input reaches the interface except where a video or OSD widget sits.
        overlay.set_overlay_pass_through(&fixed, true);
        let area = gtk::DrawingArea::new();
        area.set_size_request(1, 1);
        fixed.put(&area, 0, 0);
        vbox.pack_start(&overlay, true, true, 0);
        overlay.show_all();
        area.hide();

        let target = glib::SendWeakRef::from(area.downgrade());
        let store = Arc::new(Store::new(move || {
            let target = target.clone();
            glib::MainContext::default().invoke(move || {
                if let Some(area) = target.upgrade() {
                    area.queue_draw();
                }
            });
        }));
        let painter = store.clone();
        area.connect_draw(move |area, context| {
            paint(
                &painter,
                context,
                area.allocated_width(),
                area.allocated_height(),
            );
            glib::Propagation::Stop
        });
        Ok(Surface {
            drawable: Arc::into_raw(store) as usize,
            object: Box::into_raw(Box::new(View {
                fixed,
                area,
                osd: RefCell::new(None),
            })) as usize,
        })
    }

    fn paint(store: &Store, context: &cairo::Context, width: i32, height: i32) {
        context.set_source_rgb(0.0, 0.0, 0.0);
        let _ = context.paint();
        store.with_front(|frame, sar| {
            let Some((x, y, w, h)) = frames::fit(
                frame.width,
                frame.height,
                sar,
                f64::from(width),
                f64::from(height),
            ) else {
                return;
            };
            if frame.is_empty() {
                return;
            }
            // The image borrows the locked frame and is finished before the lock is released.
            let Ok(image) = (unsafe {
                cairo::ImageSurface::create_for_data_unsafe(
                    frame.data.as_mut_ptr(),
                    cairo::Format::Rgb24,
                    frame.width as i32,
                    frame.height as i32,
                    frame.stride as i32,
                )
            }) else {
                return;
            };
            let _ = context.save();
            context.translate(x, y);
            context.scale(w / f64::from(frame.width), h / f64::from(frame.height));
            if context.set_source_surface(&image, 0.0, 0.0).is_ok() {
                context.source().set_filter(cairo::Filter::Bilinear);
                let _ = context.paint();
            }
            let _ = context.restore();
            image.finish();
        });
    }

    pub fn drawable(surface: Surface) -> Arc<Store> {
        let store = surface.drawable as *const Store;
        unsafe {
            Arc::increment_strong_count(store);
            Arc::from_raw(store)
        }
    }

    fn place(widget: &impl IsA<gtk::Widget>, fixed: &gtk::Fixed, bounds: Bounds, scale: f64) {
        fixed.move_(
            widget,
            (bounds.x / scale).round() as i32,
            (bounds.y / scale).round() as i32,
        );
        widget.set_size_request(
            (bounds.width / scale).round().max(1.0) as i32,
            (bounds.height / scale).round().max(1.0) as i32,
        );
    }

    pub fn update(surface: Surface, bounds: Bounds, window: &WebviewWindow) {
        let object = view(surface);
        let scale = window.scale_factor().unwrap_or(1.0);
        place(&object.area, &object.fixed, bounds, scale);
        object.area.set_visible(bounds.visible);
    }

    /// Moves the OSD webview into the main window above the video. Wayland does not let
    /// applications position their own top-level windows, so the overlay cannot be a
    /// separately placed window on Linux.
    pub fn adopt_overlay(surface: Surface, overlay: &WebviewWindow) -> Result<(), String> {
        let object = view(surface);
        let vbox = overlay.default_vbox().map_err(|e| e.to_string())?;
        let content = vbox
            .children()
            .last()
            .cloned()
            .ok_or("The overlay window has no webview")?;
        vbox.remove(&content);
        object.fixed.put(&content, 0, 0);
        content.set_size_request(1, 1);
        content.hide();
        *object.osd.borrow_mut() = Some(content);
        Ok(())
    }

    pub fn place_overlay(surface: Surface, bounds: Bounds, visible: bool, window: &WebviewWindow) {
        let object = view(surface);
        let Some(osd) = object.osd.borrow().clone() else {
            return;
        };
        if visible {
            place(
                &osd,
                &object.fixed,
                bounds,
                window.scale_factor().unwrap_or(1.0),
            );
            if let Some(gdk_window) = osd.window() {
                gdk_window.raise();
            }
        }
        osd.set_visible(visible);
    }

    pub fn destroy(surface: Surface) {
        unsafe {
            let object = Box::from_raw(surface.object as *mut View);
            if let Some(osd) = object.osd.borrow_mut().take() {
                object.fixed.remove(&osd);
            }
            object.fixed.remove(&object.area);
            drop(Arc::from_raw(surface.drawable as *const Store));
        }
    }
}

#[cfg(target_os = "linux")]
pub use platform::{adopt_overlay, drawable, place_overlay};
pub use platform::{create, destroy, update};

/// The libVLC output target for this surface.
#[cfg(not(target_os = "linux"))]
pub fn drawable(surface: Surface) -> usize {
    surface.drawable
}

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
