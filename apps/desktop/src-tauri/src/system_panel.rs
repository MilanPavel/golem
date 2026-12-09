// The System panel of the tray menu, as plain data: what to draw, where, in which colour. The Mac
// view (`system_view.rs`) only walks this list and paints it, so every number and text here has a test.
// Coordinates are in points, origin top left, y grows down.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::collections::VecDeque;

use crate::system::{gb, used_of_total, Heat, Sample, MODELS_MIN};

/// Width of the panel.
pub const WIDTH: f64 = 280.0;
/// Space left and right of the content.
pub const PAD: f64 = 14.0;
/// Width of what is drawn inside the padding.
pub const INNER: f64 = WIDTH - 2.0 * PAD;
/// How many readings a graph keeps (one per second).
pub const HISTORY_LEN: usize = 60;

const H_TITLE: f64 = 20.0;
const H_BAR: f64 = 16.0;
const H_GRAPH: f64 = 40.0;
const H_MEMORY_BAR: f64 = 10.0;
const H_LEGEND_ROW: f64 = 16.0;
const H_ROW: f64 = 18.0;
const H_GAP: f64 = 8.0;
/// Space above the first and below the last block.
const MARGIN: f64 = 8.0;

/// What a colour means. The view maps it to a real colour, light or dark.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Efficiency,
    Performance,
    Gpu,
    Models,
    Other,
    Compressed,
    Free,
    /// The empty part of a bar and the graph's baseline.
    Track,
}

/// Red, green, blue, alpha, each 0 to 1.
pub type Rgba = (f64, f64, f64, f64);

/// The colour of a tone. Calm: the data tones are soft blues and greens, the rest is grey.
pub fn rgba(tone: Tone, dark: bool) -> Rgba {
    let (light, night): (Rgba, Rgba) = match tone {
        Tone::Efficiency => ((0.36, 0.62, 0.50, 1.0), (0.45, 0.74, 0.60, 1.0)),
        Tone::Performance => ((0.27, 0.45, 0.78, 1.0), (0.40, 0.58, 0.92, 1.0)),
        Tone::Gpu => ((0.62, 0.45, 0.74, 1.0), (0.74, 0.58, 0.86, 1.0)),
        Tone::Models => ((0.27, 0.45, 0.78, 1.0), (0.40, 0.58, 0.92, 1.0)),
        Tone::Other => ((0.60, 0.62, 0.66, 1.0), (0.50, 0.52, 0.56, 1.0)),
        Tone::Compressed => ((0.85, 0.65, 0.35, 1.0), (0.90, 0.72, 0.45, 1.0)),
        Tone::Free => ((0.0, 0.0, 0.0, 0.07), (1.0, 1.0, 1.0, 0.10)),
        Tone::Track => ((0.0, 0.0, 0.0, 0.08), (1.0, 1.0, 1.0, 0.12)),
    };
    if dark {
        night
    } else {
        light
    }
}

/// The last readings of each line, oldest first.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct History {
    pub cpu_efficiency: VecDeque<f32>,
    pub cpu_performance: VecDeque<f32>,
    pub gpu: VecDeque<f32>,
}

fn push_capped(line: &mut VecDeque<f32>, v: f32) {
    if line.len() == HISTORY_LEN {
        line.pop_front();
    }
    line.push_back(v.clamp(0.0, 100.0));
}

impl History {
    /// Adds one reading. A line the machine does not have (no efficiency cores, no GPU number) stays empty.
    pub fn push(&mut self, s: &Sample) {
        if let Some(e) = s.cpu_efficiency {
            push_capped(&mut self.cpu_efficiency, e);
        }
        push_capped(&mut self.cpu_performance, s.cpu_performance);
        if let Some(g) = s.gpu {
            push_capped(&mut self.gpu, g);
        }
    }
}

/// One line of a graph: points in the graph's own box, newest at the right edge.
#[derive(Clone, Debug, PartialEq)]
pub struct Series {
    pub tone: Tone,
    pub points: Vec<(f64, f64)>,
}

/// Points for readings 0 to 100 in a box `w` by `h`. The newest reading sits at the right edge, the
/// graph spans `HISTORY_LEN` readings, so a short history fills from the right.
pub fn graph_points(values: &VecDeque<f32>, w: f64, h: f64) -> Vec<(f64, f64)> {
    let step = w / (HISTORY_LEN - 1) as f64;
    let n = values.len();
    values
        .iter()
        .enumerate()
        .map(|(i, v)| {
            let x = w - (n - 1 - i) as f64 * step;
            let y = h - (f64::from(*v).clamp(0.0, 100.0) / 100.0) * h;
            (x, y)
        })
        .collect()
}

/// The four parts of the memory bar, in order.
#[derive(Clone, Debug, PartialEq)]
pub struct Segment {
    pub tone: Tone,
    pub label: &'static str,
    pub bytes: u64,
    /// Left edge and width in the bar, summing to the bar width.
    pub x: f64,
    pub w: f64,
}

/// Models · Other apps · Compressed · Free, with widths over `width`. Models are part of what the
/// machine counts as wired and active, so they are taken out of Other apps; the four sum to the total.
pub fn memory_segments(s: &Sample, width: f64) -> [Segment; 4] {
    let total = s.mem_total.max(1);
    let used = s.mem_used();
    let compressed = s.mem_compressed.min(used);
    let resident = used - compressed;
    let models = if s.models >= MODELS_MIN {
        s.models.min(resident)
    } else {
        0
    };
    let parts = [
        (Tone::Models, "Models", models),
        (Tone::Other, "Other apps", resident - models),
        (Tone::Compressed, "Compressed", compressed),
        (Tone::Free, "Free", s.mem_total.saturating_sub(used)),
    ];
    let mut x = 0.0;
    let mut out = parts.map(|(tone, label, bytes)| {
        let w = (bytes as f64 / total as f64 * width).clamp(0.0, width);
        let seg = Segment {
            tone,
            label,
            bytes,
            x,
            w,
        };
        x += w;
        seg
    });
    // Rounding: the last part takes what is left so the bar is always whole.
    let last = &mut out[3];
    last.w = (width - last.x).max(0.0);
    out
}

/// "5 min", "3 h 20 min", "2 d 4 h".
pub fn uptime_text(secs: u64) -> String {
    let (mins, hours, days) = (secs / 60, secs / 3600, secs / 86_400);
    if days > 0 {
        format!("{days} d {} h", hours % 24)
    } else if hours > 0 {
        format!("{hours} h {} min", mins % 60)
    } else {
        format!("{} min", mins.max(1))
    }
}

/// "38%".
pub fn percent_text(v: f32) -> String {
    format!("{}%", v.round().clamp(0.0, 100.0) as u32)
}

/// How wide the filled part of a bar is: use 0 to 100 over `width`.
pub fn bar_fill(percent: f32, width: f64) -> f64 {
    f64::from(percent.clamp(0.0, 100.0)) / 100.0 * width
}

/// A thing to paint.
#[derive(Clone, Debug, PartialEq)]
pub enum Block {
    /// Section title with a value at the right.
    Title {
        text: String,
        value: String,
    },
    /// A label, a bar and the value at the right.
    Bar {
        label: &'static str,
        value: String,
        fill: f64,
        tone: Tone,
    },
    /// Lines of the last 60 seconds in a box of `INNER` by `H_GRAPH`.
    Graph(Vec<Series>),
    MemoryBar(Vec<Segment>),
    /// Four entries, two per row: colour, name, size.
    Legend(Vec<(Tone, String)>),
    /// Key at the left, value at the right.
    Row {
        key: &'static str,
        value: String,
    },
    /// A line of quiet text.
    Note(String),
    Gap,
}

impl Block {
    pub fn height(&self) -> f64 {
        match self {
            Block::Title { .. } => H_TITLE,
            Block::Bar { .. } => H_BAR,
            Block::Graph(_) => H_GRAPH,
            Block::MemoryBar(_) => H_MEMORY_BAR + 4.0,
            Block::Legend(items) => items.len().div_ceil(2) as f64 * H_LEGEND_ROW,
            Block::Row { .. } | Block::Note(_) => H_ROW,
            Block::Gap => H_GAP,
        }
    }
}

/// A block and its top edge.
#[derive(Clone, Debug, PartialEq)]
pub struct Placed {
    pub y: f64,
    pub block: Block,
}

/// The whole panel: placed blocks and the height of the view.
#[derive(Clone, Debug, PartialEq)]
pub struct Layout {
    pub blocks: Vec<Placed>,
    pub height: f64,
}

/// Height of the graph box.
pub fn graph_height() -> f64 {
    H_GRAPH
}

/// Height of the memory bar itself.
pub fn memory_bar_height() -> f64 {
    H_MEMORY_BAR
}

fn heat_value(h: Heat) -> String {
    h.label().into()
}

fn blocks_for(s: &Sample, history: &History) -> Vec<Block> {
    let mut v = Vec::new();

    v.push(Block::Title {
        text: "CPU".into(),
        value: percent_text(s.cpu()),
    });
    if let Some(e) = s.cpu_efficiency {
        v.push(Block::Bar {
            label: "Efficiency",
            value: percent_text(e),
            fill: bar_fill(e, INNER),
            tone: Tone::Efficiency,
        });
    }
    v.push(Block::Bar {
        label: "Performance",
        value: percent_text(s.cpu_performance),
        fill: bar_fill(s.cpu_performance, INNER),
        tone: Tone::Performance,
    });
    let mut cpu_lines = Vec::new();
    if s.cpu_efficiency.is_some() {
        cpu_lines.push(Series {
            tone: Tone::Efficiency,
            points: graph_points(&history.cpu_efficiency, INNER, H_GRAPH),
        });
    }
    cpu_lines.push(Series {
        tone: Tone::Performance,
        points: graph_points(&history.cpu_performance, INNER, H_GRAPH),
    });
    v.push(Block::Graph(cpu_lines));
    v.push(Block::Gap);

    if let Some(g) = s.gpu {
        v.push(Block::Title {
            text: "GPU".into(),
            value: percent_text(g),
        });
        v.push(Block::Graph(vec![Series {
            tone: Tone::Gpu,
            points: graph_points(&history.gpu, INNER, H_GRAPH),
        }]));
        v.push(Block::Gap);
    }

    v.push(Block::Title {
        text: "Memory".into(),
        value: used_of_total(s.mem_used(), s.mem_total),
    });
    let segments = memory_segments(s, INNER);
    v.push(Block::MemoryBar(segments.to_vec()));
    v.push(Block::Legend(
        segments
            .iter()
            .map(|seg| (seg.tone, format!("{}  {}", seg.label, gb(seg.bytes))))
            .collect(),
    ));
    v.push(Block::Gap);

    v.push(Block::Row {
        key: "Heat",
        value: heat_value(s.heat),
    });
    v.push(Block::Row {
        key: "Awake for",
        value: uptime_text(s.uptime_secs),
    });
    v
}

/// Lays the blocks out top to bottom. Without a reading the panel is one quiet line.
pub fn layout(s: Option<&Sample>, history: &History) -> Layout {
    let blocks = match s {
        Some(s) => blocks_for(s, history),
        None => vec![Block::Note("Reading the system…".into())],
    };
    let mut y = MARGIN;
    let placed = blocks
        .into_iter()
        .map(|block| {
            let at = y;
            y += block.height();
            Placed { y: at, block }
        })
        .collect();
    Layout {
        blocks: placed,
        height: y + MARGIN,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const G: u64 = 1024 * 1024 * 1024;

    fn sample() -> Sample {
        Sample {
            cpu_efficiency: Some(10.0),
            cpu_performance: 50.0,
            cores: (4, 4),
            gpu: Some(41.0),
            mem_total: 36 * G,
            mem_wired: 5 * G,
            mem_active: 20 * G,
            mem_compressed: 2 * G,
            models: 17 * G,
            heat: Heat::Warm,
            uptime_secs: 3 * 86_400 + 4 * 3600 + 120,
        }
    }

    #[test]
    fn segments_sum_to_the_bar() {
        let segs = memory_segments(&sample(), INNER);
        let sum: f64 = segs.iter().map(|s| s.w).sum();
        assert!((sum - INNER).abs() < 1e-9);
        assert_eq!(segs[0].x, 0.0);
        for pair in segs.windows(2) {
            assert!((pair[0].x + pair[0].w - pair[1].x).abs() < 1e-9);
        }
        let bytes: u64 = segs.iter().map(|s| s.bytes).sum();
        assert_eq!(bytes, 36 * G);
    }

    #[test]
    fn models_are_taken_out_of_other_apps() {
        let segs = memory_segments(&sample(), INNER);
        assert_eq!(segs[0].bytes, 17 * G);
        assert_eq!(segs[1].bytes, 8 * G);
        assert_eq!(segs[2].bytes, 2 * G);
        assert_eq!(segs[3].bytes, 9 * G);
        assert!((segs[0].w - INNER * 17.0 / 36.0).abs() < 1e-6);
    }

    #[test]
    fn models_larger_than_used_are_cut_and_tiny_ones_dropped() {
        let mut s = sample();
        s.models = 100 * G;
        let segs = memory_segments(&s, INNER);
        assert_eq!(segs[0].bytes, 25 * G);
        assert_eq!(segs[1].bytes, 0);
        s.models = 1000;
        assert_eq!(memory_segments(&s, INNER)[0].bytes, 0);
    }

    #[test]
    fn full_memory_has_no_free_and_no_negative_width() {
        let mut s = sample();
        s.mem_active = 100 * G;
        let segs = memory_segments(&s, INNER);
        assert_eq!(segs[3].bytes, 0);
        assert!(segs.iter().all(|s| s.w >= 0.0));
        let sum: f64 = segs.iter().map(|s| s.w).sum();
        assert!((sum - INNER).abs() < 1e-9);
    }

    #[test]
    fn zero_total_does_not_divide_by_zero() {
        let mut s = sample();
        s.mem_total = 0;
        let segs = memory_segments(&s, INNER);
        assert!(segs.iter().all(|s| s.w.is_finite()));
    }

    #[test]
    fn uptime_words() {
        assert_eq!(uptime_text(0), "1 min");
        assert_eq!(uptime_text(5 * 60), "5 min");
        assert_eq!(uptime_text(3 * 3600 + 20 * 60), "3 h 20 min");
        assert_eq!(uptime_text(2 * 86_400 + 4 * 3600 + 59), "2 d 4 h");
    }

    #[test]
    fn bar_fill_is_clamped() {
        assert_eq!(bar_fill(50.0, 200.0), 100.0);
        assert_eq!(bar_fill(-5.0, 200.0), 0.0);
        assert_eq!(bar_fill(250.0, 200.0), 200.0);
    }

    #[test]
    fn percent_text_rounds() {
        assert_eq!(percent_text(37.6), "38%");
        assert_eq!(percent_text(140.0), "100%");
    }

    #[test]
    fn history_keeps_sixty_and_skips_missing_lines() {
        let mut h = History::default();
        let mut s = sample();
        s.gpu = None;
        s.cpu_efficiency = None;
        for i in 0..70 {
            s.cpu_performance = i as f32;
            h.push(&s);
        }
        assert_eq!(h.cpu_performance.len(), HISTORY_LEN);
        assert_eq!(h.cpu_performance.front(), Some(&10.0));
        assert_eq!(h.cpu_performance.back(), Some(&69.0));
        assert!(h.gpu.is_empty() && h.cpu_efficiency.is_empty());
    }

    #[test]
    fn graph_points_fill_from_the_right() {
        let v: VecDeque<f32> = [0.0, 100.0].into();
        let pts = graph_points(&v, 590.0, 40.0);
        assert_eq!(pts.len(), 2);
        assert_eq!(pts[1], (590.0, 0.0));
        assert!((pts[0].0 - 580.0).abs() < 1e-9);
        assert_eq!(pts[0].1, 40.0);
        assert!(graph_points(&VecDeque::new(), 590.0, 40.0).is_empty());
    }

    #[test]
    fn layout_stacks_blocks_without_overlap() {
        let l = layout(Some(&sample()), &History::default());
        for pair in l.blocks.windows(2) {
            assert!((pair[0].y + pair[0].block.height() - pair[1].y).abs() < 1e-9);
        }
        let last = l.blocks.last().unwrap();
        assert!((last.y + last.block.height() + MARGIN - l.height).abs() < 1e-9);
    }

    #[test]
    fn layout_texts() {
        let l = layout(Some(&sample()), &History::default());
        let b: Vec<&Block> = l.blocks.iter().map(|p| &p.block).collect();
        assert!(b.contains(&&Block::Title {
            text: "Memory".into(),
            value: "27.0 of 36 GB".into()
        }));
        assert!(b.contains(&&Block::Row {
            key: "Heat",
            value: "Warm".into()
        }));
        assert!(b.contains(&&Block::Row {
            key: "Awake for",
            value: "3 d 4 h".into()
        }));
        let legend = b.iter().find_map(|x| match x {
            Block::Legend(items) => Some(items.clone()),
            _ => None,
        });
        let legend: Vec<String> = legend.unwrap().into_iter().map(|(_, t)| t).collect();
        assert_eq!(
            legend,
            [
                "Models  17.0 GB",
                "Other apps  8.0 GB",
                "Compressed  2.0 GB",
                "Free  9.0 GB"
            ]
        );
    }

    #[test]
    fn layout_leaves_out_lines_the_machine_lacks() {
        let mut s = sample();
        s.gpu = None;
        s.cpu_efficiency = None;
        let l = layout(Some(&s), &History::default());
        let has = |f: &dyn Fn(&Block) -> bool| l.blocks.iter().any(|p| f(&p.block));
        assert!(!has(
            &|b| matches!(b, Block::Title { text, .. } if text == "GPU")
        ));
        assert!(!has(&|b| matches!(
            b,
            Block::Bar {
                label: "Efficiency",
                ..
            }
        )));
        assert!(has(&|b| matches!(
            b,
            Block::Bar {
                label: "Performance",
                ..
            }
        )));
    }

    #[test]
    fn layout_without_a_reading_is_one_note() {
        let l = layout(None, &History::default());
        assert_eq!(l.blocks.len(), 1);
        assert!(matches!(l.blocks[0].block, Block::Note(_)));
    }

    #[test]
    fn colours_differ_between_light_and_dark_and_stay_in_range() {
        for tone in [
            Tone::Efficiency,
            Tone::Performance,
            Tone::Gpu,
            Tone::Models,
            Tone::Other,
            Tone::Compressed,
            Tone::Free,
            Tone::Track,
        ] {
            let (l, d) = (rgba(tone, false), rgba(tone, true));
            assert_ne!(l, d);
            for c in [l.0, l.1, l.2, l.3, d.0, d.1, d.2, d.3] {
                assert!((0.0..=1.0).contains(&c));
            }
        }
    }
}
