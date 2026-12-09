// The System readings for the tray menu: CPU, GPU, memory, heat and uptime, read by the app itself.
// On macOS only public calls are used (Mach, sysctl, IOKit, libproc, NSProcessInfo): no root, no
// entitlements. Other systems compile the same types and read nothing ("not known"), so the readers
// are unused there until 26.9.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::sync::{LazyLock, Mutex};

use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::AppHandle;

/// How hot the machine says it is (`NSProcessInfo.thermalState`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heat {
    Normal,
    Warm,
    Hot,
    VeryHot,
}

impl Heat {
    /// The words the menu shows.
    pub fn label(self) -> &'static str {
        match self {
            Heat::Normal => "Normal",
            Heat::Warm => "Warm",
            Heat::Hot => "Hot",
            Heat::VeryHot => "Very hot",
        }
    }

    /// From the `NSProcessInfoThermalState` number: 0 nominal, 1 fair, 2 serious, 3 critical.
    pub fn from_state(state: i64) -> Heat {
        match state {
            i64::MIN..=0 => Heat::Normal,
            1 => Heat::Warm,
            2 => Heat::Hot,
            _ => Heat::VeryHot,
        }
    }
}

/// One reading of the machine. Use is 0 to 100; sizes are bytes.
#[derive(Clone, Debug, PartialEq)]
pub struct Sample {
    /// Efficiency cores. None when the chip has only one kind (Intel).
    pub cpu_efficiency: Option<f32>,
    /// Performance cores (all cores on Intel).
    pub cpu_performance: f32,
    /// How many cores of each kind: (efficiency, performance).
    pub cores: (usize, usize),
    /// None when the GPU gives no number.
    pub gpu: Option<f32>,
    pub mem_total: u64,
    pub mem_wired: u64,
    pub mem_active: u64,
    pub mem_compressed: u64,
    /// What this user's Ollama and oMLX processes hold, in bytes (0 when none run).
    pub models: u64,
    pub heat: Heat,
    pub uptime_secs: u64,
}

impl Sample {
    /// Memory in use: wired + active + compressed.
    pub fn mem_used(&self) -> u64 {
        (self.mem_wired + self.mem_active + self.mem_compressed).min(self.mem_total)
    }

    /// CPU use over all cores, weighted by how many cores each kind has.
    pub fn cpu(&self) -> f32 {
        let (e, p) = self.cores;
        let (e_use, p_use) = (self.cpu_efficiency.unwrap_or(0.0), self.cpu_performance);
        let all = (e + p).max(1) as f32;
        (e_use * e as f32 + p_use * p as f32) / all
    }
}

/// The raw counters of one core, from `host_processor_info`. They are 32 bits and wrap.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Ticks {
    pub user: u32,
    pub system: u32,
    pub nice: u32,
    pub idle: u32,
}

/// (busy, total) ticks between two readings of one core. None when a counter wrapped.
pub fn tick_delta(prev: Ticks, cur: Ticks) -> Option<(u64, u64)> {
    let d = |a: u32, b: u32| b.checked_sub(a).map(u64::from);
    let busy = d(prev.user, cur.user)? + d(prev.system, cur.system)? + d(prev.nice, cur.nice)?;
    Some((busy, busy + d(prev.idle, cur.idle)?))
}

/// Use in percent over a group of cores: busy ticks over all ticks, cores with a wrapped counter left out.
pub fn group_use(prev: &[Ticks], cur: &[Ticks]) -> Option<f32> {
    let (busy, total) = prev
        .iter()
        .zip(cur)
        .filter_map(|(p, c)| tick_delta(*p, *c))
        .fold((0u64, 0u64), |(b, t), (db, dt)| (b + db, t + dt));
    (total > 0).then(|| (busy as f64 * 100.0 / total as f64) as f32)
}

/// Efficiency and performance use. The first `efficiency` cores are efficiency cores; with 0 all are
/// performance. A group with no usable ticks reads 0.
pub fn split_use(prev: &[Ticks], cur: &[Ticks], efficiency: usize) -> (Option<f32>, f32) {
    let n = prev.len().min(cur.len());
    let efficiency = efficiency.min(n);
    let e =
        (efficiency > 0).then(|| group_use(&prev[..efficiency], &cur[..efficiency]).unwrap_or(0.0));
    let p = group_use(&prev[efficiency..n], &cur[efficiency..n]).unwrap_or(0.0);
    (e, p)
}

const GIB: f64 = 1024.0 * 1024.0 * 1024.0;

/// "17.2 GB".
pub fn gb(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / GIB)
}

/// "27.2 of 36 GB": a whole total has no decimal.
pub fn used_of_total(used: u64, total: u64) -> String {
    let t = total as f64 / GIB;
    let total = if (t - t.round()).abs() < 0.05 {
        format!("{}", t.round() as u64)
    } else {
        format!("{t:.1}")
    };
    format!("{:.1} of {total} GB", used as f64 / GIB)
}

fn percent(v: f32) -> String {
    format!("{}%", v.round().clamp(0.0, 100.0) as u32)
}

/// `CPU 38%`.
pub fn cpu_line(s: &Sample) -> String {
    format!("CPU {}", percent(s.cpu()))
}

/// `GPU 41%`, or None when the GPU gives no number.
pub fn gpu_line(s: &Sample) -> Option<String> {
    s.gpu.map(|g| format!("GPU {}", percent(g)))
}

/// `Memory 27.2 of 36 GB`.
pub fn memory_line(s: &Sample) -> String {
    format!("Memory {}", used_of_total(s.mem_used(), s.mem_total))
}

/// `Models hold 17.2 GB`, or None when they hold nothing.
pub fn models_line(s: &Sample) -> Option<String> {
    (s.models >= MODELS_MIN).then(|| format!("Models hold {}", gb(s.models)))
}

/// Below 0.1 GB (idle helper processes) the Models row is left out.
pub const MODELS_MIN: u64 = 107_374_182;

/// Whether the Models row exists for this reading.
pub fn has_models_row(s: Option<&Sample>) -> bool {
    s.and_then(models_line).is_some()
}

/// The System row itself: `System    GPU 41% · 27.2 of 36 GB`. Without a reading it is just `System`.
pub fn row_text(s: Option<&Sample>) -> String {
    let Some(s) = s else {
        return "System".into();
    };
    let mem = used_of_total(s.mem_used(), s.mem_total);
    match gpu_line(s) {
        Some(gpu) => format!("System    {gpu} · {mem}"),
        None => format!("System    {mem}"),
    }
}

/// One reading, or None where this system cannot be read. The CPU part waits a moment between two
/// tick readings, so call it off the main thread.
pub fn read_now() -> Option<Sample> {
    #[cfg(target_os = "macos")]
    {
        mac::read()
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

// libc marks the Mach calls as deprecated in favour of the mach2 crate; one more crate is not worth it.
#[cfg(target_os = "macos")]
#[allow(deprecated)]
mod mac {
    use std::ffi::{c_char, c_void, CString};
    use std::mem::{size_of, zeroed};
    use std::time::Duration;

    use core_foundation::base::{kCFAllocatorDefault, CFType, TCFType};
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef, CFMutableDictionaryRef};
    use core_foundation::number::CFNumber;
    use core_foundation::string::CFString;

    use super::{split_use, Heat, Sample, Ticks};

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOServiceMatching(name: *const c_char) -> CFMutableDictionaryRef;
        fn IOServiceGetMatchingServices(
            main_port: u32,
            matching: CFDictionaryRef,
            existing: *mut u32,
        ) -> i32;
        fn IOIteratorNext(iterator: u32) -> u32;
        fn IORegistryEntryCreateCFProperties(
            entry: u32,
            properties: *mut CFMutableDictionaryRef,
            allocator: *const c_void,
            options: u32,
        ) -> i32;
        fn IOObjectRelease(object: u32) -> i32;
    }

    #[link(name = "Foundation", kind = "framework")]
    extern "C" {}

    fn sysctl_value<T: Copy>(name: &str) -> Option<T> {
        let name = CString::new(name).ok()?;
        // SAFETY: `value` is a plain-old-data buffer of the size passed in `len`.
        unsafe {
            let mut value: T = zeroed();
            let mut len = size_of::<T>();
            let rc = libc::sysctlbyname(
                name.as_ptr(),
                (&mut value as *mut T).cast(),
                &mut len,
                std::ptr::null_mut(),
                0,
            );
            (rc == 0 && len == size_of::<T>()).then_some(value)
        }
    }

    /// Per-core tick counters.
    fn ticks() -> Option<Vec<Ticks>> {
        // SAFETY: the array the kernel returns is read inside its length and freed with vm_deallocate.
        unsafe {
            let mut count: libc::natural_t = 0;
            let mut info: libc::processor_info_array_t = std::ptr::null_mut();
            let mut info_count: libc::mach_msg_type_number_t = 0;
            let rc = libc::host_processor_info(
                libc::mach_host_self(),
                libc::PROCESSOR_CPU_LOAD_INFO,
                &mut count,
                &mut info,
                &mut info_count,
            );
            if rc != 0 || info.is_null() {
                return None;
            }
            let raw = std::slice::from_raw_parts(info, info_count as usize);
            let states = libc::CPU_STATE_MAX as usize;
            let out = raw
                .chunks_exact(states)
                .map(|c| Ticks {
                    user: c[libc::CPU_STATE_USER as usize] as u32,
                    system: c[libc::CPU_STATE_SYSTEM as usize] as u32,
                    nice: c[libc::CPU_STATE_NICE as usize] as u32,
                    idle: c[libc::CPU_STATE_IDLE as usize] as u32,
                })
                .collect();
            libc::vm_deallocate(
                libc::mach_task_self(),
                info as libc::vm_address_t,
                info_count as usize * size_of::<i32>(),
            );
            Some(out)
        }
    }

    /// How many efficiency cores the chip has: 0 on Intel and on chips with one kind of core.
    fn efficiency_cores() -> usize {
        match sysctl_value::<i32>("hw.nperflevels") {
            Some(levels) if levels >= 2 => sysctl_value::<i32>("hw.perflevel1.logicalcpu")
                .map(|n| n.max(0) as usize)
                .unwrap_or(0),
            _ => 0,
        }
    }

    /// GPU "Device Utilization %", the busiest accelerator when there are several.
    fn gpu_use() -> Option<f32> {
        // SAFETY: standard IOKit calls; every object returned is released.
        unsafe {
            let matching = IOServiceMatching(c"IOAccelerator".as_ptr());
            if matching.is_null() {
                return None;
            }
            let mut iter = 0u32;
            // 0 is kIOMainPortDefault. The call consumes `matching`.
            if IOServiceGetMatchingServices(0, matching as CFDictionaryRef, &mut iter) != 0 {
                return None;
            }
            let mut best: Option<f32> = None;
            loop {
                let entry = IOIteratorNext(iter);
                if entry == 0 {
                    break;
                }
                let mut props: CFMutableDictionaryRef = std::ptr::null_mut();
                if IORegistryEntryCreateCFProperties(
                    entry,
                    &mut props,
                    kCFAllocatorDefault.cast(),
                    0,
                ) == 0
                    && !props.is_null()
                {
                    let props: CFDictionary<CFString, CFType> =
                        CFDictionary::wrap_under_create_rule(props as CFDictionaryRef);
                    if let Some(v) = device_utilization(&props) {
                        best = Some(best.map_or(v, |b| b.max(v)));
                    }
                }
                IOObjectRelease(entry);
            }
            IOObjectRelease(iter);
            best
        }
    }

    fn device_utilization(props: &CFDictionary<CFString, CFType>) -> Option<f32> {
        let stats = props.find(CFString::from_static_string("PerformanceStatistics"))?;
        let stats = stats.downcast::<CFDictionary>()?;
        let key = CFString::from_static_string("Device Utilization %");
        let value = stats.find(key.as_concrete_TypeRef() as *const c_void)?;
        // SAFETY: the value is a CFType; its real type is checked by `downcast` below.
        let value = unsafe { CFType::wrap_under_get_rule(*value as _) };
        value
            .downcast::<CFNumber>()?
            .to_f64()
            .map(|v| v.clamp(0.0, 100.0) as f32)
    }

    /// (total, wired, active, compressed) bytes.
    fn memory() -> Option<(u64, u64, u64, u64)> {
        let total: u64 = sysctl_value("hw.memsize")?;
        // SAFETY: `stats` is the size the call is told; the count is in 32-bit words.
        unsafe {
            let mut stats: libc::vm_statistics64 = zeroed();
            let mut count = (size_of::<libc::vm_statistics64>() / size_of::<i32>()) as u32;
            let rc = libc::host_statistics64(
                libc::mach_host_self(),
                libc::HOST_VM_INFO64,
                (&mut stats as *mut libc::vm_statistics64).cast(),
                &mut count,
            );
            if rc != 0 {
                return None;
            }
            let page = libc::sysconf(libc::_SC_PAGESIZE).max(4096) as u64;
            Some((
                total,
                stats.wire_count as u64 * page,
                stats.active_count as u64 * page,
                stats.compressor_page_count as u64 * page,
            ))
        }
    }

    fn heat() -> Heat {
        use objc2::runtime::AnyObject;
        use objc2::{class, msg_send};
        // SAFETY: NSProcessInfo.processInfo is a shared object; thermalState is an NSInteger.
        let state: isize = unsafe {
            let info: *mut AnyObject = msg_send![class!(NSProcessInfo), processInfo];
            if info.is_null() {
                return Heat::Normal;
            }
            msg_send![info, thermalState]
        };
        Heat::from_state(state as i64)
    }

    fn uptime_secs() -> u64 {
        let Some(boot) = sysctl_value::<libc::timeval>("kern.boottime") else {
            return 0;
        };
        // SAFETY: time(NULL) only reads the clock.
        let now = unsafe { libc::time(std::ptr::null_mut()) };
        (now - boot.tv_sec).max(0) as u64
    }

    /// True when a process name or path is an Ollama or oMLX one.
    pub(super) fn is_model_process(name: &str, path: &str) -> bool {
        let hit = |s: &str| {
            let s = s.to_lowercase();
            s.contains("ollama") || s.contains("omlx")
        };
        hit(name) || hit(path)
    }

    /// The memory (`phys_footprint`, what Activity Monitor calls "Memory") of this user's Ollama and
    /// oMLX processes. Processes of other users refuse the call and count nothing.
    fn models_bytes() -> u64 {
        // SAFETY: buffers are sized for what each libproc call is told.
        unsafe {
            let n = libc::proc_listallpids(std::ptr::null_mut(), 0);
            if n <= 0 {
                return 0;
            }
            let mut pids = vec![0 as libc::pid_t; n as usize + 64];
            let got = libc::proc_listallpids(
                pids.as_mut_ptr().cast(),
                (pids.len() * size_of::<libc::pid_t>()) as i32,
            );
            let mut sum = 0u64;
            for &pid in pids.iter().take(got.max(0) as usize).filter(|p| **p > 0) {
                let mut name = [0u8; 256];
                let len = libc::proc_name(pid, name.as_mut_ptr().cast(), name.len() as u32);
                let name = String::from_utf8_lossy(&name[..len.max(0) as usize]).into_owned();
                let mut path = [0u8; 4096];
                let len = libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32);
                let path = String::from_utf8_lossy(&path[..len.max(0) as usize]).into_owned();
                if !is_model_process(&name, &path) {
                    continue;
                }
                let mut info: libc::rusage_info_v2 = zeroed();
                let rc = libc::proc_pid_rusage(
                    pid,
                    libc::RUSAGE_INFO_V2,
                    (&mut info as *mut libc::rusage_info_v2).cast(),
                );
                if rc == 0 {
                    sum += info.ri_phys_footprint;
                }
            }
            sum
        }
    }

    pub(super) fn read() -> Option<Sample> {
        let first = ticks()?;
        let (total, wired, active, compressed) = memory()?;
        std::thread::sleep(Duration::from_millis(250));
        let second = ticks()?;
        let efficiency = efficiency_cores().min(second.len());
        let (cpu_efficiency, cpu_performance) = split_use(&first, &second, efficiency);
        Some(Sample {
            cpu_efficiency,
            cpu_performance,
            cores: (efficiency, second.len() - efficiency),
            gpu: gpu_use(),
            mem_total: total,
            mem_wired: wired,
            mem_active: active,
            mem_compressed: compressed,
            models: models_bytes(),
            heat: heat(),
            uptime_secs: uptime_secs(),
        })
    }
}

/// The items of the System submenu, kept so a new reading only sets their text.
struct Handles {
    row: Submenu<tauri::Wry>,
    cpu: MenuItem<tauri::Wry>,
    gpu: MenuItem<tauri::Wry>,
    memory: MenuItem<tauri::Wry>,
    /// None when the menu was built without the Models row.
    models: Option<MenuItem<tauri::Wry>>,
}

#[derive(Default)]
struct Shared {
    last: Option<Sample>,
    /// The last 60 readings, for the graphs of the Mac panel.
    history: crate::system_panel::History,
    handles: Option<Handles>,
    reading: bool,
    /// Kept so the panel's timer can ask for a reading.
    app: Option<AppHandle>,
}

static SHARED: LazyLock<Mutex<Shared>> = LazyLock::new(Mutex::default);

fn shared() -> std::sync::MutexGuard<'static, Shared> {
    SHARED.lock().unwrap_or_else(|e| e.into_inner())
}

/// The last reading, if any.
pub fn last() -> Option<Sample> {
    shared().last.clone()
}

/// The last reading with the history behind it, for the panel.
pub fn panel_state() -> (Option<Sample>, crate::system_panel::History) {
    let state = shared();
    (state.last.clone(), state.history.clone())
}

/// Reads and redraws the panel. The timer of the panel calls this once a second while it is on screen.
#[cfg(target_os = "macos")]
pub fn refresh_panel() {
    let app = shared().app.clone();
    if let Some(app) = app {
        refresh(&app);
    }
}

fn set_texts(h: &Handles, s: Option<&Sample>) {
    let _ = h.row.set_text(row_text(s));
    let _ = h.cpu.set_text(s.map_or("CPU …".into(), cpu_line));
    let _ = h
        .gpu
        .set_text(s.and_then(gpu_line).unwrap_or_else(|| "GPU …".into()));
    let _ = h.memory.set_text(s.map_or("Memory …".into(), memory_line));
    if let (Some(item), Some(text)) = (&h.models, s.and_then(models_line)) {
        let _ = item.set_text(text);
    }
}

/// Adds the System submenu to a menu being built, with the texts of the last reading. On systems that
/// cannot be read it adds nothing. The new items replace the ones kept from the menu before.
pub fn append_menu(app: &AppHandle, menu: &Menu<tauri::Wry>) -> tauri::Result<()> {
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    let last = last();
    let item = |id: &str, text: String| MenuItem::with_id(app, id, text, false, None::<&str>);
    let cpu = item("sys_cpu", "CPU …".into())?;
    let gpu = item("sys_gpu", "GPU …".into())?;
    let memory = item("sys_memory", "Memory …".into())?;
    let models = match last.as_ref().and_then(models_line) {
        Some(text) => Some(item("sys_models", text)?),
        None => None,
    };
    let row = Submenu::with_id_and_items(app, "system", "System", true, &[&cpu, &gpu, &memory])?;
    if let Some(models) = &models {
        row.append(models)?;
    }
    let handles = Handles {
        row,
        cpu,
        gpu,
        memory,
        models,
    };
    set_texts(&handles, last.as_ref());
    menu.append(&handles.row)?;
    {
        let mut state = shared();
        state.handles = Some(handles);
        state.app = Some(app.clone());
    }
    // On a Mac the panel replaces the text lines, once this menu is on the tray.
    #[cfg(target_os = "macos")]
    crate::system_view::install(app);
    Ok(())
}

/// Reads now and sets the texts of the open menu. Call when the tray is clicked: nothing is read while
/// the menu is closed. A reading still running makes this a no-op.
pub fn refresh(app: &AppHandle) {
    if !cfg!(target_os = "macos") {
        return;
    }
    // A click may come after a rebuild that the panel is not in yet, and wakes a panel that is on screen.
    #[cfg(target_os = "macos")]
    {
        let app = app.clone();
        let _ = app.clone().run_on_main_thread(move || {
            crate::system_view::install_now(&app);
            crate::system_view::wake();
        });
    }
    if std::mem::replace(&mut shared().reading, true) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let sample = read_now();
        let handle = app.clone();
        let _ = handle.run_on_main_thread(move || {
            let mut state = shared();
            state.reading = false;
            let before = state.handles.as_ref().is_some_and(|h| h.models.is_some());
            if let Some(s) = sample {
                state.history.push(&s);
                state.last = Some(s);
            }
            if let Some(h) = &state.handles {
                set_texts(h, state.last.as_ref());
            }
            let now = has_models_row(state.last.as_ref());
            drop(state);
            #[cfg(target_os = "macos")]
            crate::system_view::redraw();
            // The row appears or goes away: build the menu again once.
            if before != now {
                crate::tray::refresh_menu(&app);
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(user: u32, system: u32, nice: u32, idle: u32) -> Ticks {
        Ticks {
            user,
            system,
            nice,
            idle,
        }
    }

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
            mem_compressed: G + G / 5,
            models: 17 * G + G / 5,
            heat: Heat::Normal,
            uptime_secs: 100,
        }
    }

    #[test]
    fn use_from_two_readings() {
        assert_eq!(
            tick_delta(t(0, 0, 0, 0), t(30, 10, 10, 50)),
            Some((50, 100))
        );
        assert_eq!(
            group_use(&[t(0, 0, 0, 0)], &[t(30, 10, 10, 50)]),
            Some(50.0)
        );
        assert_eq!(group_use(&[t(5, 5, 5, 5)], &[t(5, 5, 5, 5)]), None);
    }

    #[test]
    fn a_wrapped_counter_is_skipped() {
        assert_eq!(tick_delta(t(u32::MAX, 0, 0, 0), t(3, 0, 0, 10)), None);
        let prev = [t(u32::MAX, 0, 0, 0), t(0, 0, 0, 0)];
        let cur = [t(3, 0, 0, 10), t(10, 0, 0, 10)];
        assert_eq!(group_use(&prev, &cur), Some(50.0));
        assert_eq!(group_use(&prev[..1], &cur[..1]), None);
    }

    #[test]
    fn first_cores_are_efficiency_cores() {
        let prev = [t(0, 0, 0, 0); 4];
        let cur = [
            t(10, 0, 0, 90),
            t(10, 0, 0, 90),
            t(80, 0, 0, 20),
            t(60, 0, 0, 40),
        ];
        assert_eq!(split_use(&prev, &cur, 2), (Some(10.0), 70.0));
        // Intel: no split, all cores performance.
        assert_eq!(split_use(&prev, &cur, 0), (None, 40.0));
        // More efficiency cores than cores is cut to the cores there are.
        assert_eq!(split_use(&prev, &cur, 9), (Some(40.0), 0.0));
    }

    #[test]
    fn heat_words() {
        assert_eq!(Heat::from_state(0), Heat::Normal);
        assert_eq!(Heat::from_state(1).label(), "Warm");
        assert_eq!(Heat::from_state(2).label(), "Hot");
        assert_eq!(Heat::from_state(3).label(), "Very hot");
    }

    #[test]
    fn bytes_to_text() {
        assert_eq!(gb(17 * G + G / 5), "17.2 GB");
        assert_eq!(used_of_total(27 * G + G / 5, 36 * G), "27.2 of 36 GB");
        assert_eq!(used_of_total(G, 36 * G + G / 2), "1.0 of 36.5 GB");
    }

    #[test]
    fn memory_free_is_total_minus_used() {
        let s = sample();
        assert_eq!(s.mem_used(), 26 * G + G / 5);
    }

    #[test]
    fn menu_texts() {
        let s = sample();
        assert_eq!(cpu_line(&s), "CPU 30%");
        assert_eq!(gpu_line(&s).as_deref(), Some("GPU 41%"));
        assert_eq!(memory_line(&s), "Memory 26.2 of 36 GB");
        assert_eq!(models_line(&s).as_deref(), Some("Models hold 17.2 GB"));
        assert_eq!(row_text(Some(&s)), "System    GPU 41% · 26.2 of 36 GB");
        assert_eq!(row_text(None), "System");
        let none = Sample {
            gpu: None,
            models: 0,
            ..s
        };
        assert_eq!(row_text(Some(&none)), "System    26.2 of 36 GB");
        assert_eq!(gpu_line(&none), None);
        assert_eq!(models_line(&none), None);
    }

    #[test]
    fn models_row_exists_only_with_something_to_say() {
        let s = sample();
        assert!(has_models_row(Some(&s)));
        assert!(!has_models_row(None));
        let idle = Sample {
            models: 16_221_024,
            ..sample()
        };
        assert!(!has_models_row(Some(&idle)));
        assert_eq!(models_line(&idle), None);
        let edge = Sample {
            models: MODELS_MIN,
            ..sample()
        };
        assert_eq!(models_line(&edge).as_deref(), Some("Models hold 0.1 GB"));
        let none = Sample {
            models: 0,
            ..sample()
        };
        assert!(!has_models_row(Some(&none)));
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn other_systems_read_nothing() {
        assert_eq!(read_now(), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn model_processes_by_name_or_path() {
        assert!(mac::is_model_process("ollama", ""));
        assert!(mac::is_model_process(
            "python3.12",
            "/Users/x/.venv/bin/omlx"
        ));
        assert!(mac::is_model_process("Ollama Helper", ""));
        assert!(!mac::is_model_process("golem", "/Applications/Golem.app"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn real_sample_is_in_range() {
        let s = read_now().expect("a sample on macOS");
        println!("{s:#?}");
        println!(
            "{} | {} | {:?} | {}",
            row_text(Some(&s)),
            cpu_line(&s),
            gpu_line(&s),
            memory_line(&s)
        );
        assert!((0.0..=100.0).contains(&s.cpu()));
        assert!((0.0..=100.0).contains(&s.cpu_performance));
        assert!(s.cpu_efficiency.is_none_or(|e| (0.0..=100.0).contains(&e)));
        assert!(s.gpu.is_none_or(|g| (0.0..=100.0).contains(&g)));
        assert!(s.mem_total >= 4 * G);
        assert!(s.mem_wired > 0 && s.mem_active > 0);
        assert!(s.mem_used() <= s.mem_total);
        assert!(s.uptime_secs > 0);
        assert!(s.cores.0 + s.cores.1 > 0);
    }
}
