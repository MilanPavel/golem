// The native System panel (macOS): one NSView, drawn by hand, set as the view of a menu item in the
// System submenu. All numbers, texts, positions and colours come from `system_panel`; this file only
// creates the view, paints the placed blocks and runs a one second timer while the view is on screen.
//
// Nothing here may panic: an Objective-C callback that panics aborts the app. Every step that can fail
// returns early and leaves the text lines of the submenu as they are.
#![cfg(target_os = "macos")]

use std::cell::RefCell;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{define_class, msg_send, sel, DeclaredClass, MainThreadOnly};
use objc2_app_kit::{
    NSAppearanceCustomization, NSBezierPath, NSColor, NSFont, NSFontAttributeName,
    NSForegroundColorAttributeName, NSMenu, NSMenuItem, NSStringDrawing, NSView,
};
use objc2_foundation::{
    MainThreadMarker, NSDictionary, NSPoint, NSRect, NSRunLoop, NSRunLoopCommonModes, NSSize,
    NSString, NSTimer,
};
use tauri::AppHandle;

use crate::system_panel::{self as panel, Block, Tone};

/// The id of the tray icon (see `tray.rs`).
const TRAY_ID: &str = "golem";
/// Marks the menu item that holds the panel, so it is added once per menu.
const ITEM_TAG: isize = 2605;
/// Seconds between readings while the panel is on screen.
const TICK: f64 = 1.0;

struct Ivars {
    timer: RefCell<Option<Retained<NSTimer>>>,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Ivars]
    struct PanelView;

    impl PanelView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }

        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, _dirty: NSRect) {
            // Being drawn means being on screen: make sure the clock runs.
            self.start_timer();
            paint(self);
        }

        #[unsafe(method(viewDidMoveToWindow))]
        fn view_did_move_to_window(&self) {
            let _: () = unsafe { msg_send![super(self), viewDidMoveToWindow] };
            if self.window().is_some() {
                self.start_timer();
            } else {
                self.stop_timer();
            }
        }

        #[unsafe(method(tick:))]
        fn tick(&self, _timer: &AnyObject) {
            // Off screen: stop before reading anything.
            if !self.window().is_some_and(|w| w.isVisible()) {
                self.stop_timer();
                return;
            }
            crate::system::refresh_panel();
        }
    }
);

impl PanelView {
    fn new(mtm: MainThreadMarker, height: f64) -> Retained<Self> {
        let this = mtm.alloc::<Self>().set_ivars(Ivars {
            timer: RefCell::new(None),
        });
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(panel::WIDTH, height));
        unsafe { msg_send![super(this), initWithFrame: frame] }
    }

    fn start_timer(&self) {
        if self.ivars().timer.borrow().is_some() {
            return;
        }
        let target: &AnyObject = self;
        let timer = unsafe {
            NSTimer::timerWithTimeInterval_target_selector_userInfo_repeats(
                TICK,
                target,
                sel!(tick:),
                None,
                true,
            )
        };
        timer.setTolerance(TICK * 0.2);
        // Common modes: the default mode does not run while a menu is tracking.
        unsafe { NSRunLoop::currentRunLoop().addTimer_forMode(&timer, NSRunLoopCommonModes) };
        *self.ivars().timer.borrow_mut() = Some(timer);
        // A fresh reading right away, so an old picture is not shown for a second.
        crate::system::refresh_panel();
    }

    fn stop_timer(&self) {
        if let Some(timer) = self.ivars().timer.borrow_mut().take() {
            timer.invalidate();
        }
    }
}

thread_local! {
    /// The panel of the menu now on the tray. Main thread only.
    static VIEW: RefCell<Option<Retained<PanelView>>> = const { RefCell::new(None) };
}

/// Puts the panel into the System submenu of the tray menu, if it is not there yet, and hides the text
/// lines. Safe to call at any time and from any thread; does nothing when the tray has no such submenu.
/// Call after the menu is set on the tray.
pub fn install(app: &AppHandle) {
    let handle = app.clone();
    // From another thread the job runs after the main thread has finished what it is doing, which
    // includes setting the new menu.
    std::thread::spawn(move || {
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || install_now(&app));
    });
}

/// The same, called on the main thread with the menu in place (the tray click).
pub fn install_now(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    let _ = tray.with_inner_tray_icon(|inner| {
        let menu = inner.ns_status_item()?.menu(MainThreadMarker::new()?)?;
        add_to_menu(&menu)
    });
}

fn add_to_menu(menu: &NSMenu) -> Option<()> {
    let mtm = MainThreadMarker::new()?;
    let submenu = menu
        .itemArray()
        .iter()
        .find(|item| item.title().to_string().starts_with("System"))?
        .submenu()?;
    if submenu.itemWithTag(ITEM_TAG).is_some() {
        return Some(());
    }
    let (last, history) = crate::system::panel_state();
    let height = panel::layout(last.as_ref(), &history).height;
    let view = PanelView::new(mtm, height);
    let item = NSMenuItem::new(mtm);
    item.setTag(ITEM_TAG);
    item.setView(Some(&view));
    let old = submenu.itemArray();
    submenu.addItem(&item);
    // The panel took over: the text lines stay (they carry the row's numbers) but are not shown.
    for text_line in old.iter() {
        text_line.setHidden(true);
    }
    VIEW.with(|v| *v.borrow_mut() = Some(view));
    Some(())
}

/// Starts the clock of the panel if it is on screen. Call on the main thread.
pub fn wake() {
    VIEW.with(|v| {
        if let Some(view) = v.borrow().as_ref() {
            if view.window().is_some_and(|w| w.isVisible()) {
                view.start_timer();
            }
        }
    });
}

/// Paints the panel again with the newest numbers. Call on the main thread.
pub fn redraw() {
    VIEW.with(|v| {
        if let Some(view) = v.borrow().as_ref() {
            let (last, history) = crate::system::panel_state();
            let height = panel::layout(last.as_ref(), &history).height;
            if (view.frame().size.height - height).abs() > 0.5 {
                view.setFrameSize(NSSize::new(panel::WIDTH, height));
            }
            view.setNeedsDisplay(true);
        }
    });
}

// Painting. Only the bits that cannot be plain data live here: fonts, the real colours, AppKit calls.

fn color(tone: Tone, dark: bool) -> Retained<NSColor> {
    let (r, g, b, a) = panel::rgba(tone, dark);
    NSColor::colorWithSRGBRed_green_blue_alpha(r, g, b, a)
}

fn rect(x: f64, y: f64, w: f64, h: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(w, h))
}

fn fill_round(x: f64, y: f64, w: f64, h: f64, radius: f64, c: &NSColor) {
    c.setFill();
    NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(rect(x, y, w, h), radius, radius)
        .fill();
}

struct Text {
    attrs: Retained<NSDictionary<NSString, AnyObject>>,
}

impl Text {
    fn new(size: f64, bold: bool, c: &NSColor) -> Text {
        let font = if bold {
            NSFont::boldSystemFontOfSize(size)
        } else {
            NSFont::systemFontOfSize(size)
        };
        let font: &AnyObject = &font;
        let c: &AnyObject = c;
        let attrs = unsafe {
            NSDictionary::from_slices(
                &[NSFontAttributeName, NSForegroundColorAttributeName],
                &[font, c],
            )
        };
        Text { attrs }
    }

    fn width(&self, s: &str) -> f64 {
        unsafe { NSString::from_str(s).sizeWithAttributes(Some(&self.attrs)) }.width
    }

    fn draw(&self, s: &str, x: f64, y: f64) {
        unsafe {
            NSString::from_str(s).drawAtPoint_withAttributes(NSPoint::new(x, y), Some(&self.attrs))
        }
    }

    fn draw_right(&self, s: &str, right: f64, y: f64) {
        self.draw(s, right - self.width(s), y);
    }
}

fn is_dark(view: &NSView) -> bool {
    view.effectiveAppearance()
        .name()
        .to_string()
        .to_lowercase()
        .contains("dark")
}

fn paint(view: &PanelView) {
    let dark = is_dark(view);
    let (last, history) = crate::system::panel_state();
    let layout = panel::layout(last.as_ref(), &history);

    let primary = Text::new(12.0, true, &NSColor::labelColor());
    let value = Text::new(12.0, false, &NSColor::secondaryLabelColor());
    let small = Text::new(11.0, false, &NSColor::secondaryLabelColor());
    let track = color(Tone::Track, dark);
    let (left, right) = (panel::PAD, panel::PAD + panel::INNER);

    for placed in &layout.blocks {
        let y = placed.y;
        match &placed.block {
            Block::Title { text, value: v } => {
                primary.draw(text, left, y + 2.0);
                value.draw_right(v, right, y + 2.0);
            }
            Block::Bar {
                label,
                value: v,
                fill,
                tone,
            } => {
                const LABEL_W: f64 = 80.0;
                const VALUE_W: f64 = 34.0;
                small.draw(label, left, y + 1.0);
                small.draw_right(v, right, y + 1.0);
                let bar_x = left + LABEL_W;
                let bar_w = panel::INNER - LABEL_W - VALUE_W;
                let filled = (fill / panel::INNER * bar_w).clamp(0.0, bar_w);
                fill_round(bar_x, y + 5.0, bar_w, 6.0, 3.0, &track);
                if filled > 0.5 {
                    fill_round(
                        bar_x,
                        y + 5.0,
                        filled.max(6.0),
                        6.0,
                        3.0,
                        &color(*tone, dark),
                    );
                }
            }
            Block::Graph(series) => {
                fill_round(left, y, panel::INNER, panel::graph_height(), 4.0, &track);
                for line in series {
                    if line.points.len() < 2 {
                        continue;
                    }
                    let path = NSBezierPath::bezierPath();
                    path.setLineWidth(1.4);
                    for (i, (px, py)) in line.points.iter().enumerate() {
                        let p = NSPoint::new(left + px, y + py);
                        if i == 0 {
                            path.moveToPoint(p);
                        } else {
                            path.lineToPoint(p);
                        }
                    }
                    color(line.tone, dark).setStroke();
                    path.stroke();
                }
            }
            Block::MemoryBar(segments) => {
                let h = panel::memory_bar_height();
                let clip = NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(
                    rect(left, y + 2.0, panel::INNER, h),
                    4.0,
                    4.0,
                );
                if let Some(ctx) = objc2_app_kit::NSGraphicsContext::currentContext() {
                    ctx.saveGraphicsState();
                    clip.addClip();
                    for seg in segments {
                        if seg.w > 0.0 {
                            color(seg.tone, dark).setFill();
                            NSBezierPath::fillRect(rect(left + seg.x, y + 2.0, seg.w, h));
                        }
                    }
                    ctx.restoreGraphicsState();
                }
            }
            Block::Legend(items) => {
                let col_w = panel::INNER / 2.0;
                for (i, (tone, text)) in items.iter().enumerate() {
                    let x = left + (i % 2) as f64 * col_w;
                    let row_y = y + (i / 2) as f64 * 16.0;
                    let dot = if *tone == Tone::Free {
                        Tone::Track
                    } else {
                        *tone
                    };
                    fill_round(x, row_y + 4.0, 8.0, 8.0, 2.0, &color(dot, dark));
                    small.draw(text, x + 13.0, row_y + 1.0);
                }
            }
            Block::Row { key, value: v } => {
                small.draw(key, left, y + 2.0);
                value.draw_right(v, right, y + 2.0);
            }
            Block::Note(text) => small.draw(text, left, y + 2.0),
            Block::Gap => {}
        }
    }
}
