#![cfg_attr(not(test), windows_subsystem = "windows")]

mod discord;
mod engine;

use eframe::egui::{self, Color32, CornerRadius, CursorIcon, FontData, FontFamily, FontId, Frame, RichText, Stroke, TextStyle};
use engine::{Msg, Paths, Reporter};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::Arc;

const BLACK: Color32 = Color32::BLACK;
const WHITE: Color32 = Color32::WHITE;
const LINE: Color32 = Color32::from_rgb(0x26, 0x26, 0x26);
const TRACK: Color32 = Color32::from_rgb(0x14, 0x14, 0x14);
const MUTED: Color32 = Color32::from_rgb(0x8a, 0x8a, 0x8a);
const LOG_TEXT: Color32 = Color32::from_rgb(0xb4, 0xb4, 0xb4);
const ERROR: Color32 = Color32::from_rgb(0xff, 0x5c, 0x5c);
const TITLE: &str = "TestCord Manager";
const MAX_LOG_LINES: usize = 3000;
const LICENSE: &str = include_str!("../LICENSE");

#[derive(Clone)]
enum Action {
    Install(String, String),
    Fix(String, String),
    Uninject,
    Transfer,
}

struct App {
    installs: Vec<String>,
    target: String,
    source_input: String,
    branch: String,
    log: Vec<String>,
    status: String,
    progress: f32,
    running: bool,
    waiting: bool,
    cancel: Arc<AtomicBool>,
    rx: Option<Receiver<Msg>>,
    title_bar_done: bool,
    show_license: bool,
}

impl App {
    fn new(cc: &eframe::CreationContext<'_>) -> Self {
        apply_style(&cc.egui_ctx);
        let mut app = Self {
            installs: Vec::new(),
            target: String::new(),
            source_input: engine::DEFAULT_REPO_URL.into(),
            branch: engine::DEFAULT_BRANCH.into(),
            log: Vec::new(),
            status: "Ready".into(),
            progress: 0.0,
            running: false,
            waiting: false,
            cancel: Arc::new(AtomicBool::new(false)),
            rx: None,
            title_bar_done: false,
            show_license: false,
        };
        match Paths::from_env() {
            Ok(paths) => {
                if let Some(saved) = engine::saved_source(&paths.base) {
                    app.source_input = saved;
                }
                if let Some(saved_branch) = engine::saved_branch(&paths.base) {
                    app.branch = saved_branch;
                }
                app.installs = discord::find_installs(&paths.local_app_data)
                    .into_iter()
                    .map(|install| install.label)
                    .collect();
                // With no Discord at all, Install sets up the stable version.
                app.target = app.installs.first().cloned().unwrap_or_else(|| "Discord".into());
            }
            Err(e) => app.push_log(format!("ERROR: {e}")),
        }
        app
    }

    fn push_log(&mut self, message: String) {
        self.log.push(format!("{}  {message}", clock()));
        if self.log.len() > MAX_LOG_LINES {
            self.log.drain(..self.log.len() - MAX_LOG_LINES);
        }
    }

    fn start(&mut self, action: Action, ctx: &egui::Context) {
        let paths = match Paths::from_env() {
            Ok(paths) => paths,
            Err(e) => return self.push_log(format!("ERROR: {e}")),
        };
        let (tx, rx) = channel();
        self.rx = Some(rx);
        self.running = true;
        self.progress = 0.0;
        self.cancel.store(false, Ordering::SeqCst);
        let reporter = Reporter::new(tx, ctx.clone());
        let target = self.target.clone();
        let cancel = self.cancel.clone();
        std::thread::spawn(move || {
            let result = match action {
                Action::Install(src, branch) => engine::install(&reporter, &paths, &target, &src, &branch, &cancel),
                Action::Fix(src, branch) => engine::fix_install(&reporter, &paths, &target, &src, &branch, &cancel),
                Action::Uninject => engine::uninject(&reporter, &paths, &target),
                Action::Transfer => engine::transfer(&reporter, &paths, &target),
            };
            if let Err(e) = result {
                reporter.status("Error");
                reporter.log(format!("ERROR: {e}"));
            }
            reporter.done();
        });
    }

    fn drain_messages(&mut self) {
        let Some(rx) = self.rx.take() else { return };
        let mut finished = false;
        while let Ok(msg) = rx.try_recv() {
            match msg {
                Msg::Log(line) => self.push_log(line),
                Msg::Status(text) => self.status = text,
                Msg::Progress(value) => self.progress = value,
                Msg::Waiting(value) => self.waiting = value,
                Msg::Done => finished = true,
            }
        }
        if finished {
            self.running = false;
            self.waiting = false;
        } else {
            self.rx = Some(rx);
        }
    }
}

impl App {
    fn license_window(&mut self, ctx: &egui::Context) {
        let modal = egui::Modal::new(egui::Id::new("license"))
            .frame(Frame::new().fill(BLACK).stroke(Stroke::new(1.0_f32, LINE)).inner_margin(16))
            .show(ctx, |ui| {
                ui.set_width(372.0);
                ui.label(RichText::new("License").size(16.0).color(WHITE));
                ui.add_space(10.0);
                egui::ScrollArea::vertical().max_height(340.0).auto_shrink(false).show(ui, |ui| {
                    for line in LICENSE.lines() {
                        let heading = line.trim_start_matches('#');
                        if heading.len() != line.len() {
                            ui.add_space(6.0);
                            ui.label(RichText::new(heading.trim()).size(13.0).color(WHITE));
                        } else if line.is_empty() {
                            ui.add_space(4.0);
                        } else {
                            ui.add(egui::Label::new(RichText::new(plain(line)).size(11.0).color(LOG_TEXT)).wrap());
                        }
                    }
                });
                ui.add_space(12.0);
                button(ui, "Close", false, ui.available_width(), 32.0).clicked()
            });
        if modal.inner || modal.should_close() {
            self.show_license = false;
        }
    }
}

/// Strips the Markdown emphasis and in-page links out of a license line.
fn plain(line: &str) -> String {
    let mut out = line.replace("***", "").replace("**", "").replace('`', "");
    while let (Some(open), Some(mid)) = (out.find('['), out.find("](#")) {
        let Some(close) = out[mid..].find(')').map(|i| mid + i) else { break };
        if open > mid {
            break;
        }
        out = format!("{}{}{}", &out[..open], &out[open + 1..mid], &out[close + 1..]);
    }
    out.trim_matches(|c| c == '<' || c == '>').to_string()
}

impl eframe::App for App {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        if !self.title_bar_done {
            black_title_bar();
            self.title_bar_done = true;
        }
        self.drain_messages();
        if self.waiting {
            ctx.request_repaint_after(std::time::Duration::from_millis(500));
        }
        let mut clicked = None;

        egui::CentralPanel::default()
            .frame(Frame::new().fill(BLACK).inner_margin(24))
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.label(RichText::new("TestCord").size(20.0).color(WHITE));
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        ui.label(RichText::new(&self.status).size(12.0).color(MUTED));
                    });
                });
                ui.add_space(14.0);
                ui.add(
                    egui::ProgressBar::new(self.progress)
                        .desired_height(2.0)
                        .corner_radius(0)
                        .fill(WHITE),
                );
                ui.add_space(14.0);

                if self.installs.len() > 1 {
                    ui.add_enabled_ui(!self.running, |ui| {
                        egui::ComboBox::from_id_salt("target")
                            .selected_text(self.target.clone())
                            .show_ui(ui, |ui| {
                                for label in &self.installs {
                                    ui.selectable_value(&mut self.target, label.clone(), label);
                                }
                            });
                    });
                    ui.add_space(10.0);
                }

                ui.add_enabled_ui(!self.running, |ui| {
                    ui.label(RichText::new("Source (.git repo URL or .zip link / path):").size(11.0).color(MUTED));
                    ui.add_space(3.0);
                    let edit = egui::TextEdit::singleline(&mut self.source_input)
                        .hint_text("https://... (.git or .zip link, or local path)")
                        .desired_width(ui.available_width());
                    let res = ui.add(edit);
                    if res.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)) && !self.running {
                        clicked = Some(Action::Install(self.source_input.clone(), self.branch.clone()));
                    }
                    ui.add_space(8.0);
                    ui.horizontal(|ui| {
                        ui.label(RichText::new("Branch:").size(11.0).color(MUTED));
                        egui::ComboBox::from_id_salt("branch")
                            .selected_text(self.branch.clone())
                            .show_ui(ui, |ui| {
                                for &branch in &engine::BRANCHES {
                                    ui.selectable_value(&mut self.branch, branch.to_string(), branch);
                                }
                            });
                    });
                });
                ui.add_space(10.0);

                let log_height = (ui.available_height() - 160.0).max(60.0);
                egui::ScrollArea::vertical()
                    .max_height(log_height)
                    .min_scrolled_height(log_height)
                    .auto_shrink(false)
                    .stick_to_bottom(true)
                    .show(ui, |ui| {
                        for line in &self.log {
                            let color = if line.contains("ERROR:") {
                                ERROR
                            } else if line.contains("SUCCESS:") {
                                WHITE
                            } else {
                                LOG_TEXT
                            };
                            ui.add(egui::Label::new(RichText::new(line).monospace().color(color)).wrap());
                        }
                    });
                ui.add_space(14.0);

                let width = ui.available_width();
                if self.waiting {
                    if button(ui, "Cancel", false, width, 44.0).clicked() {
                        self.cancel.store(true, Ordering::SeqCst);
                    }
                } else {
                    ui.add_enabled_ui(!self.running, |ui| {
                        if button(ui, "Install", true, width, 44.0).clicked() {
                            clicked = Some(Action::Install(self.source_input.clone(), self.branch.clone()));
                        }
                    });
                }
                ui.add_space(8.0);
                ui.add_enabled_ui(!self.running, |ui| {
                    ui.horizontal(|ui| {
                        let half = (width - ui.spacing().item_spacing.x) / 2.0;
                        if button(ui, "Fix Install", false, half, 36.0).clicked() {
                            clicked = Some(Action::Fix(self.source_input.clone(), self.branch.clone()));
                        }
                        if button(ui, "Uninject", false, half, 36.0).clicked() {
                            clicked = Some(Action::Uninject);
                        }
                    });
                    ui.add_space(6.0);
                    ui.vertical_centered(|ui| {
                        let link = egui::Button::new(RichText::new("Transfer from Equicord / Vencord").size(11.0).color(MUTED)).frame(false);
                        if ui.add(link).on_hover_cursor(CursorIcon::PointingHand).clicked() {
                            clicked = Some(Action::Transfer);
                        }
                    });
                });
                ui.add_space(2.0);
                ui.vertical_centered(|ui| {
                    ui.hyperlink_to(
                        RichText::new("Credits: visiuun (github.com/visiuun) & dxrx99").size(11.0).color(MUTED),
                        "https://github.com/visiuun",
                    );
                    let link = egui::Button::new(RichText::new("License: PolyForm Noncommercial").size(11.0).color(MUTED).underline()).frame(false);
                    if ui.add(link).on_hover_cursor(CursorIcon::PointingHand).clicked() {
                        self.show_license = true;
                    }
                });
            });

        if self.show_license {
            self.license_window(ctx);
        }

        if let Some(action) = clicked {
            self.start(action, ctx);
        }
    }
}

fn button(ui: &mut egui::Ui, text: &str, primary: bool, width: f32, height: f32) -> egui::Response {
    let (fill, color, stroke) = if primary { (WHITE, BLACK, WHITE) } else { (BLACK, WHITE, LINE) };
    ui.add_sized(
        [width, height],
        egui::Button::new(RichText::new(text).size(13.0).color(color))
            .fill(fill)
            .stroke(Stroke::new(1.0_f32, stroke))
            .corner_radius(CornerRadius::same(4)),
    )
    .on_hover_cursor(CursorIcon::PointingHand)
}

/// The local time as HH:MM:SS.
fn clock() -> String {
    #[repr(C)]
    #[derive(Default)]
    struct SystemTime {
        year: u16,
        month: u16,
        day_of_week: u16,
        day: u16,
        hour: u16,
        minute: u16,
        second: u16,
        milliseconds: u16,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocalTime(time: *mut SystemTime);
    }
    let mut now = SystemTime::default();
    // SAFETY: GetLocalTime only writes to the struct it is given, which matches SYSTEMTIME.
    unsafe { GetLocalTime(&mut now) };
    format!("{:02}:{:02}:{:02}", now.hour, now.minute, now.second)
}

/// Turns the Windows title bar and border black. Older Windows versions ignore this.
fn black_title_bar() {
    type Hwnd = *mut core::ffi::c_void;
    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(class: *const u16, title: *const u16) -> Hwnd;
    }
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(hwnd: Hwnd, attribute: u32, value: *const core::ffi::c_void, size: u32) -> i32;
    }
    const DARK_MODE: u32 = 20;
    const BORDER_COLOR: u32 = 34;
    const CAPTION_COLOR: u32 = 35;

    let title: Vec<u16> = TITLE.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: `title` is NUL-terminated, the handle is checked, and each value is a
    // u32 whose pointer and size are valid for the duration of the call.
    unsafe {
        let hwnd = FindWindowW(std::ptr::null(), title.as_ptr());
        if hwnd.is_null() {
            return;
        }
        for (attribute, value) in [(DARK_MODE, 1u32), (BORDER_COLOR, 0), (CAPTION_COLOR, 0)] {
            DwmSetWindowAttribute(hwnd, attribute, (&value as *const u32).cast(), 4);
        }
    }
}

/// A small white ring on black, drawn here so no image file is needed.
fn icon() -> egui::IconData {
    const SIZE: u32 = 32;
    let center = (SIZE as f32 - 1.0) / 2.0;
    let mut rgba = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    for y in 0..SIZE {
        for x in 0..SIZE {
            let distance = (x as f32 - center).hypot(y as f32 - center);
            let shade = if (9.0..=12.0).contains(&distance) { 255 } else { 0 };
            rgba.extend_from_slice(&[shade, shade, shade, 255]);
        }
    }
    egui::IconData { rgba, width: SIZE, height: SIZE }
}

fn apply_style(ctx: &egui::Context) {
    let mut fonts = egui::FontDefinitions::default();
    for (name, file, family) in [
        ("segoe", r"C:\Windows\Fonts\segoeui.ttf", FontFamily::Proportional),
        ("consolas", r"C:\Windows\Fonts\consola.ttf", FontFamily::Monospace),
    ] {
        if let Ok(bytes) = std::fs::read(file) {
            fonts.font_data.insert(name.to_string(), Arc::new(FontData::from_owned(bytes)));
            if let Some(list) = fonts.families.get_mut(&family) {
                list.insert(0, name.to_string());
            }
        }
    }
    ctx.set_fonts(fonts);

    let mut style = (*ctx.style()).clone();
    let mut visuals = egui::Visuals::dark();
    visuals.panel_fill = BLACK;
    visuals.window_fill = BLACK;
    visuals.extreme_bg_color = TRACK;
    visuals.selection.bg_fill = Color32::from_rgb(0x33, 0x33, 0x33);
    for widget in [&mut visuals.widgets.inactive, &mut visuals.widgets.hovered, &mut visuals.widgets.active] {
        widget.bg_fill = BLACK;
        widget.weak_bg_fill = BLACK;
        widget.bg_stroke = Stroke::new(1.0_f32, LINE);
    }
    style.visuals = visuals;
    style.spacing.scroll.floating = true;
    style.text_styles.insert(TextStyle::Monospace, FontId::monospace(11.0));
    style.text_styles.insert(TextStyle::Body, FontId::proportional(13.0));
    ctx.set_style(style);
}

fn main() -> eframe::Result<()> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title(TITLE)
            .with_inner_size([460.0, 560.0])
            .with_resizable(false)
            .with_icon(Arc::new(icon())),
        ..Default::default()
    };
    eframe::run_native(TITLE, options, Box::new(|cc| Ok(Box::new(App::new(cc)))))
}
