// SPDX-License-Identifier: AGPL-3.0-only
//! Local-only hints. Never attached to the engine report or outgoing payload.
use crate::engine::Report;
#[path = "stamp_ocr.rs"]
mod stamp_ocr;
#[cfg(test)]
#[path = "stamp_ocr_tests.rs"]
mod stamp_ocr_tests;

/// Call once after inventory inside the native spawn_blocking scan, never per
/// header. The progress callback carries no source data; cancellation is polled
/// every 20ms while decoding. Non-macOS returns existing metadata-only hints.
/// This returns catalog references, never recognized words or frame bytes.
pub fn recognize_with_ocr(
    root: &Path,
    report: &Report,
    cancel: &std::sync::atomic::AtomicBool,
    mut progress: impl FnMut(),
) -> (serde_json::Value, Option<&'static Camera>) {
    if report.cancelled {
        return (
            serde_json::json!({"confidence":"unknown","reason":"Local recognition cancelled."}),
            None,
        );
    }
    if let Some(value) = crate::ddpai_log::recognition(report) {
        // No catalog maximum or accessory protocol role becomes installed-channel evidence.
        return (value, None);
    }
    let evidence = stamp_ocr::probe(root, report, cancel, &mut progress);
    if report.cancelled || cancel.load(std::sync::atomic::Ordering::Relaxed) {
        return (
            serde_json::json!({"confidence":"unknown","reason":"Local recognition cancelled."}),
            None,
        );
    }
    recognition_from_stamp(root, report, &evidence)
}

fn recognition_from_stamp(
    root: &Path,
    report: &Report,
    evidence: &stamp_ocr::Evidence,
) -> (serde_json::Value, Option<&'static Camera>) {
    if let Some(c) = stamp_ocr::unique(evidence, report) {
        return (
            serde_json::json!({"manufacturer":c.manufacturer,"model":c.model,"channelCount":c.channel_count,"channelSetup":c.channel_setup,"confidence":"supported","reason":"Local bottom-of-frame model stamp corroborated by known filename and folder evidence; editable suggestion, not device authentication."}),
            Some(c),
        );
    }
    let (mut value, camera) = recognize_metadata(root, report);
    // Even a single incompatible identity is a veto. A partial OCR batch must
    // never let a spoofed root label override recognized contradictory evidence.
    if !evidence.identities.is_empty() || (evidence.attempted && !evidence.complete) {
        value
            .as_object_mut()
            .unwrap()
            .retain(|key, _| !["model", "channelCount", "channelSetup"].contains(&key.as_str()));
        value["confidence"] = serde_json::json!("unknown");
        value["reason"] = serde_json::json!(
            "Conflicting or incomplete local model-stamp evidence; choose the camera manually."
        );
        return (value, None);
    }
    (value, camera)
}

use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path, sync::{Arc, LazyLock}};
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Camera {
    pub id: String,
    pub manufacturer: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    pub channel_count: usize,
    pub channel_setup: String,
    #[serde(skip_serializing, default)]
    patterns: Vec<Pattern>,
    #[serde(skip_serializing, default)]
    folders: Vec<String>,
}
#[derive(Clone, Deserialize)]
struct Pattern {
    pattern: String,
    channel_group: Option<usize>,
    mode_group: Option<usize>,
    #[serde(default)]
    channels: BTreeMap<String, String>,
    #[serde(default)]
    modes: BTreeMap<String, String>,
}
static CATALOG: LazyLock<Vec<Camera>> = LazyLock::new(|| {
    let v: serde_json::Value = serde_json::from_str(include_str!("../assets/camera-catalog.json"))
        .expect("embedded catalog");
    serde_json::from_value(v["cameras"].clone()).expect("embedded camera records")
});
pub fn catalog() -> &'static [Camera] {
    &CATALOG
}
fn normalized(s: &str) -> String {
    s.chars()
        .filter(char::is_ascii_alphanumeric)
        .flat_map(char::to_lowercase)
        .collect()
}
/// Compiled once per distinct catalog pattern: recognition tests every camera
/// against every retained sample. Only catalog patterns reach this cache.
fn compiled(pattern: &str) -> Option<Arc<regex::Regex>> {
    static CACHE: LazyLock<std::sync::Mutex<BTreeMap<String, Option<Arc<regex::Regex>>>>> =
        LazyLock::new(Default::default);
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(regex) = cache.get(pattern) {
        return regex.clone();
    }
    #[cfg(test)]
    COMPILES.with(|n| n.set(n.get() + 1));
    let regex = regex::Regex::new(pattern).ok().map(Arc::new);
    cache.insert(pattern.to_owned(), regex.clone());
    regex
}
#[cfg(test)]
thread_local!(static COMPILES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) });
fn pattern_matches(camera: &Camera, name: &str) -> bool {
    name.len() <= 256
        && camera
            .patterns
            .iter()
            .any(|p| compiled(&p.pattern).is_some_and(|r| r.is_match(name)))
}
pub fn sample_hints(camera: &Camera, name: &str) -> (Option<String>, Option<String>) {
    for p in &camera.patterns {
        if name.len() > 256 {
            break;
        }
        let Some(re) = compiled(&p.pattern) else {
            continue;
        };
        let Some(c) = re.captures(name) else { continue };
        let channel = p
            .channel_group
            .and_then(|g| c.get(g))
            .and_then(|v| p.channels.get(v.as_str()))
            .cloned();
        let mode = p
            .mode_group
            .and_then(|g| c.get(g))
            .and_then(|v| p.modes.get(v.as_str()))
            .cloned();
        // This profile's canonical evidence establishes a single front camera,
        // although the filename has no channel token. Callers must use validated
        // native context (or all-candidate consensus), never an owner's selection.
        let channel = channel.or_else(|| {
            catalog()
                .iter()
                .any(|known| {
                    known.id == camera.id
                        && known.channel_count == 1
                        && known.channel_setup == "front"
                })
                .then(|| "front".to_owned())
        });
        return (channel, mode);
    }
    (None, None)
}
/// Folder-aware context for a validated native camera, not an owner assertion.
/// Parking placement identifies only broad parking context, never capture cadence,
/// Auto Event Detection, motion/impact cause, or another parking subtype.
pub fn sample_hints_for_folder(
    camera: &Camera,
    name: &str,
    folder: &str,
) -> (Option<String>, Option<String>) {
    let (channel, mode) = sample_hints(camera, name);
    if camera.id != "viofo-a119m-pro" || !pattern_matches(camera, name) {
        return (channel, mode);
    }
    let folder_mode = match folder {
        "DCIM/Parking" | "DCIM/Parking/RO" => Some("parking"),
        "DCIM/Movie" => Some("normal"),
        // RO establishes protection, not driving/parking or trigger cause.
        "DCIM/Movie/RO" => Some("protected"),
        _ => None,
    };
    (channel, folder_mode.map(str::to_owned).or(mode))
}
/// Backward-compatible once-per-scan recognition (model stamp or corroborated
/// model label). Prefer recognize_with_ocr to share scan cancellation/progress.
/// Shared sibling patterns alone never select an exact model.
pub fn recognize(root: &Path, report: &Report) -> (serde_json::Value, Option<&'static Camera>) {
    recognize_with_ocr(
        root,
        report,
        &std::sync::atomic::AtomicBool::new(false),
        || {},
    )
}

fn recognize_metadata(
    root: &Path,
    report: &Report,
) -> (serde_json::Value, Option<&'static Camera>) {
    recognize_metadata_with_catalog(root, report, catalog())
}

fn recognize_metadata_with_catalog<'a>(
    root: &Path,
    report: &Report,
    cameras: &'a [Camera],
) -> (serde_json::Value, Option<&'a Camera>) {
    let label = normalized(root.file_name().and_then(|s| s.to_str()).unwrap_or(""));
    let candidates: Vec<_> = cameras
        .iter()
        .filter(|c| {
            std::iter::once(&c.model).chain(&c.aliases).any(|model| {
                let name = normalized(model);
                !name.is_empty()
                    && (label == name
                        || label == normalized(&format!("{}{}", c.manufacturer, model)))
            })
        })
        .filter(|c| {
            report
                .folders
                .iter()
                .any(|f| c.folders.iter().any(|p| p.eq_ignore_ascii_case(&f.path)))
                && report
                    .folders
                    .iter()
                    .flat_map(|f| &f.samples)
                    .any(|s| pattern_matches(c, &s.local_name))
        })
        .collect();
    if candidates.len() == 1 {
        let c = candidates[0];
        // N4-series filenames are shared: require the observed three-channel specs,
        // not bitrate or a guess from an A/B/C suffix alone.
        let specs_ok = c.id != "vantrue-n4-pro-s"
            || [("A", 3840, 2160), ("B", 1920, 1080), ("C", 2560, 1440)]
                .iter()
                .all(|(token, w, h)| {
                    report.folders.iter().flat_map(|f| &f.samples).any(|s| {
                        s.local_name.ends_with(&format!("_{token}.MP4"))
                            && s.video
                                .as_ref()
                                .is_some_and(|v| v.width == *w && v.height == *h)
                    })
                });
        if specs_ok {
            return (
                serde_json::json!({"manufacturer":c.manufacturer,"model":c.model,"channelCount":c.channel_count,"channelSetup":c.channel_setup,"confidence":"supported","reason":"Model label corroborated by known filename and folder evidence; editable suggestion, not device authentication."}),
                Some(c),
            );
        }
    }
    let families: std::collections::BTreeSet<_> = cameras
        .iter()
        .filter(|c| {
            report
                .folders
                .iter()
                .flat_map(|f| &f.samples)
                .any(|s| pattern_matches(c, &s.local_name))
        })
        .map(|c| c.manufacturer.as_str())
        .collect();
    // Candidate suggestions are deliberately separate from the exact model and
    // return no native Camera authority. Even a sole pattern match is not identity.
    // Keep this IPC-only list bounded and free of source names, tags and paths.
    let suggestions: Vec<_> = cameras
        .iter()
        .filter(|c| {
            report.folders.iter().any(|f| {
                c.folders.iter().any(|p| p.eq_ignore_ascii_case(&f.path))
                    && f.samples.iter().any(|s| pattern_matches(c, &s.local_name))
            })
        })
        .take(16)
        .map(|c| serde_json::json!({"id":c.id,"manufacturer":c.manufacturer,"model":c.model}))
        .collect();
    let mut value = serde_json::json!({"confidence":"unknown","reason":"No unique model evidence. Shared filename patterns cannot identify an exact model.","candidates":suggestions});
    if families.len() == 1 {
        value["manufacturer"] = serde_json::json!(families.first().unwrap());
        value["confidence"] = serde_json::json!("pattern");
    }
    if families.is_empty() && report.folders.iter().any(|f| {
        matches!(f.path.to_ascii_lowercase().as_str(), "dcim/200video/front" | "dcim/200video/inside" | "dcim/200video/rear") && f.file_count > 0
    }) {
        value["manufacturer"] = serde_json::json!("DDPAI");
        value["reason"] = serde_json::json!("Shared DDPAI numbered-folder layout; choose the model and recording unit manually. This does not identify Z100 Master or an installed rear camera.");
    }
    (value, None)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_patterns_compile_once_not_per_camera_and_sample() {
        let match_all = || {
            for name in ["personal.MP4", "20300101_120000_00001_N_A.MP4"] {
                for camera in catalog() {
                    pattern_matches(camera, name);
                    sample_hints(camera, name);
                }
            }
        };
        match_all();
        let compiles = COMPILES.with(|n| n.get());
        match_all();
        assert_eq!(COMPILES.with(|n| n.get()), compiles);
    }
    #[test]
    fn neoline_layout_suggests_family_without_exact_model() {
        use crate::engine::{Folder, Sample};
        let camera = catalog().iter().find(|c| c.id == "neoline-9300s").unwrap();
        assert_eq!((camera.manufacturer.as_str(), camera.model.as_str(), camera.channel_count), ("Neoline", "X-COP 9300s", 1));
        let report = Report {
            folders: vec![Folder {
                path: "Driving".into(),
                samples: vec![Sample { local_name: "INF_20300101_120000.MP4".into(), ..Sample::default() }],
                ..Folder::default()
            }],
            ..Report::default()
        };
        for label in ["Untitled", "NO NAME"] {
            let (value, exact) = recognize_metadata(Path::new(label), &report);
            assert!(exact.is_none() && value.get("model").is_none(), "{value}");
            assert_eq!(value["manufacturer"], "Neoline");
            assert_eq!(value["confidence"], "pattern");
            assert!(value["candidates"].as_array().unwrap().iter().any(|c| c["id"] == "neoline-9300s"));
        }
        for name in ["INF_20300101_120000.JPG", "INF_20300101_1200.MP4", "EVT_20300101_120000.MP4", "XINF_20300101_120000.MP4"] {
            assert!(!pattern_matches(camera, name), "{name}");
        }
    }
    #[test]
    fn e1_sibling_filename_hints_match_without_resolving_shared_identity() {
        use crate::engine::{Folder, Sample};
        for id in ["vantrue-e1-pro", "vantrue-e1-pro-s"] {
            let camera = catalog().iter().find(|c| c.id == id).unwrap();
            for (token, mode) in [
                ("N", "normal"),
                ("P", "parking"),
                ("E", "event"),
                ("T", "timelapse"),
            ] {
                for extension in ["MP4", "JPG"] {
                    let name = format!("20300101_120000_00001_{token}_A.{extension}");
                    assert_eq!(
                        sample_hints(camera, &name),
                        (Some("front".into()), Some(mode.into())),
                        "{id}"
                    );
                }
            }
            // Startup (B) and manual (M) clips were observed on the E1 Pro S only.
            for (token, mode) in [("B", "normal"), ("M", "manual")] {
                let hints = sample_hints(camera, &format!("20300101_120000_00001_{token}_A.MP4"));
                if id == "vantrue-e1-pro-s" {
                    assert_eq!(hints, (Some("front".into()), Some(mode.into())));
                } else {
                    assert_eq!(hints, (None, None));
                }
            }
            for name in [
                "20300101_120000_00001_X_A.MP4",
                "20300101_120000_00001_N_B.MP4",
                "20300101_120000_00001_N_AxMP4",
                "20300101_120000_00001_N_A.MP4.extra",
            ] {
                assert_eq!(sample_hints(camera, name), (None, None));
            }
        }
        let report = Report {
            folders: vec![Folder {
                path: "Normal".into(),
                samples: vec![Sample {
                    local_name: "20300101_120000_00001_N_A.MP4".into(),
                    ..Sample::default()
                }],
                ..Folder::default()
            }],
            ..Report::default()
        };
        let (value, camera) = recognize_metadata(Path::new("Untitled"), &report);
        assert!(camera.is_none());
        assert!(value.get("model").is_none());
        for id in ["vantrue-e1-pro", "vantrue-e1-pro-s"] {
            assert!(value["candidates"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["id"] == id));
        }
    }
    #[test]
    fn rove_filename_hints_use_valid_grammar_not_a_literal_backslash() {
        let camera = catalog().iter().find(|c| c.id == "rove-r2-4k-pro").unwrap();
        assert_eq!(
            sample_hints(camera, "2030_0101_120000_001.MP4"),
            (Some("front".into()), None)
        );
        for name in [
            "2030_0101_120000_001xMP4",
            "2030_0101_120000_001.MP4.extra",
            "2030_0101_120000_001.JPG",
        ] {
            assert_eq!(sample_hints(camera, name), (None, None));
        }
    }
    #[test]
    fn malformed_patterns_are_not_silently_repaired_at_runtime() {
        let mut camera = catalog()
            .iter()
            .find(|c| c.id == "vantrue-e1-pro")
            .unwrap()
            .clone();
        camera.patterns[0].pattern =
            r"^(\\d{8})_(\\d{6})_(\\d{5})_([NPET])_([A])\\.(MP4|JPG)$".into();
        assert_eq!(
            sample_hints(&camera, "20300101_120000_00001_N_A.MP4"),
            (None, None)
        );
    }
    // Synthetic future native profile, never inserted into the embedded catalog.
    fn h1_fixture() -> Vec<Camera> {
        let mut cameras: Vec<_> = catalog()
            .iter()
            .filter(|c| c.id.starts_with("vueroid-s1-"))
            .cloned()
            .collect();
        cameras.push(
            serde_json::from_value(serde_json::json!({
                "id":"vueroid-h1", "manufacturer":"Vueroid", "model":"H1 QHD Infinite",
                "aliases":["H1", "H1 QHD"], "channelCount":1, "channelSetup":"front",
                "folders":["INF", "EVENT", "PARK", "PEVENT", "USER", "BOOKMARK"],
                "patterns":[{"pattern":r"^(\d{8})_(\d{6})_([A-Z]+)_([A-Z])\.mp4$"}]
            }))
            .unwrap(),
        );
        cameras
    }
    fn vueroid_report(name: &str) -> Report {
        use crate::engine::{Folder, Sample};
        Report {
            scanned_files: 1,
            folders: vec![Folder {
                path: "INF".into(),
                samples: vec![Sample {
                    local_name: name.into(),
                    ..Sample::default()
                }],
                ..Folder::default()
            }],
            ..Report::default()
        }
    }
    #[test]
    fn h1_synthetic_labels_require_native_filename_and_folder_evidence() {
        let cameras = h1_fixture();
        let report = vueroid_report("20300101_120000_INF_N.mp4");
        for label in [
            "H1",
            "H1QHD",
            "H1-QHD",
            "H1 QHD",
            "H1 QHD Infinite",
            "Vueroid H1-QHD",
        ] {
            let (value, camera) =
                recognize_metadata_with_catalog(Path::new(label), &report, &cameras);
            assert_eq!(camera.unwrap().id, "vueroid-h1", "{label}");
            assert_eq!(value["model"], "H1 QHD Infinite");
            assert_eq!(value["channelCount"], 1);
            assert!(!value.to_string().contains("20300101"));
            assert!(recognize_metadata_with_catalog(
                Path::new(label),
                &Report::default(),
                &cameras
            )
            .1
            .is_none());
        }
        let mut wrong_folder = report.clone();
        wrong_folder.folders[0].path = "personal".into();
        assert!(
            recognize_metadata_with_catalog(Path::new("H1"), &wrong_folder, &cameras)
                .1
                .is_none()
        );
        let (value, camera) =
            recognize_metadata_with_catalog(Path::new("Untitled"), &report, &cameras);
        assert!(camera.is_none());
        assert!(value.get("model").is_none());
        assert_eq!(value["candidates"].as_array().unwrap().len(), 1);
        assert_eq!(value["candidates"][0]["id"], "vueroid-h1");
    }
    #[test]
    fn h1_synthetic_and_s1_evidence_never_steal_each_others_identity() {
        let cameras = h1_fixture();
        assert_eq!(cameras.len(), 3);
        let h1 = vueroid_report("20300101_120000_INF_N.mp4");
        let s1 = vueroid_report("20300101_120000_INF_F_N.mp4");
        for c in &cameras {
            let report = if c.id == "vueroid-h1" { &h1 } else { &s1 };
            assert_eq!(
                recognize_metadata_with_catalog(Path::new(&c.model), report, &cameras)
                    .1
                    .unwrap()
                    .id,
                c.id
            );
            let other = if c.id == "vueroid-h1" { &s1 } else { &h1 };
            assert!(
                recognize_metadata_with_catalog(Path::new(&c.model), other, &cameras)
                    .1
                    .is_none()
            );
        }
        // An alias collision must retain the existing fail-closed ambiguity rule.
        let mut conflicting = cameras.last().unwrap().clone();
        conflicting.id = "synthetic-collision".into();
        let mut ambiguous = cameras.clone();
        ambiguous.push(conflicting);
        assert!(
            recognize_metadata_with_catalog(Path::new("H1"), &h1, &ambiguous)
                .1
                .is_none()
        );
    }
    #[test]
    fn h1_exact_manual_label_is_valid_owner_data_without_native_authority() {
        let labels: crate::payload::Labels = serde_json::from_value(serde_json::json!({
            "manufacturer":"Vueroid", "model":"H1 QHD Infinite", "channelSetup":"front",
            "channelCount":1, "firmware":"", "settings":"", "quality":"unknown",
            "parkingMode":"unknown", "timeLapseFps":null
        }))
        .unwrap();
        labels.validate().unwrap();
        let report = vueroid_report("20300101_120000_INF_N.mp4");
        assert!(report.recognized_camera_id.is_none());
        let review = crate::payload::prepare(&report, &labels).unwrap();
        let public: serde_json::Value = serde_json::from_str(&review.public_json).unwrap();
        assert_eq!(public["camera"]["model"], "H1 QHD Infinite");
        assert!(report.recognized_camera_id.is_none());
    }
    #[test]
    fn embedded_h1_aliases_and_s1_profiles_remain_distinct() {
        let cameras = catalog();
        let h1: Vec<_> = cameras.iter().filter(|c| c.id == "vueroid-h1").collect();
        assert_eq!(h1.len(), 1);
        assert_eq!(h1[0].model, "H1 QHD Infinite");
        assert_eq!(h1[0].channel_count, 1);
        assert!(!h1[0].patterns.is_empty() && !h1[0].folders.is_empty());
        let h1_report = vueroid_report("20300101_120000_INF_N.mp4");
        let s1_report = vueroid_report("20300101_120000_INF_F_N.mp4");
        for label in ["H1", "H1QHD", "H1-QHD", "H1 QHD Infinite"] {
            let (_, matched) = recognize_metadata(Path::new(label), &h1_report);
            assert_eq!(matched.unwrap().id, "vueroid-h1");
            assert!(recognize_metadata(Path::new(label), &s1_report).1.is_none());
        }
        for id in ["vueroid-s1-qhd-infinite", "vueroid-s1-4k-infinite"] {
            let sibling = cameras.iter().find(|c| c.id == id).unwrap();
            assert!(recognize_metadata(Path::new(&sibling.model), &h1_report)
                .1
                .is_none());
            assert_eq!(
                recognize_metadata(Path::new(&sibling.model), &s1_report)
                    .1
                    .unwrap()
                    .id,
                id
            );
        }
    }
    #[test]
    fn catalog_is_bounded_and_public() {
        assert_eq!(catalog().len(), 105);
        let text = serde_json::to_string(catalog()).unwrap();
        assert!(!text.contains("/Volumes/") && !text.contains("sourceSha256"));
        for c in catalog() {
            assert!(c.channel_count <= 8);
            if c.channel_count == 0 {
                assert!(c.channel_setup.is_empty());
                assert!(c.patterns.is_empty() && c.folders.is_empty());
            }
        }
    }
    #[test]
    fn selector_only_identity_cannot_supply_exact_recognition() {
        use crate::engine::{Folder, Sample};
        let camera = catalog()
            .iter()
            .find(|c| c.id == "vantrue-ondash-r2")
            .unwrap();
        assert_eq!(camera.channel_count, 0);
        assert!(camera.patterns.is_empty() && camera.folders.is_empty());
        let mut report = Report::default();
        let mut folder = Folder {
            path: "Normal".into(),
            ..Folder::default()
        };
        folder.samples.push(Sample {
            local_name: "20251211_184930_01110_N_A.MP4".into(),
            ..Sample::default()
        });
        report.folders.push(folder);
        let (value, recognized) = recognize(Path::new("/Volumes/OnDash R2"), &report);
        assert!(recognized.is_none());
        assert!(value.get("model").is_none());
    }
    #[test]
    fn bare_label_never_identifies() {
        let (v, c) = recognize(Path::new("/Volumes/N4 Pro S"), &Report::default());
        assert!(c.is_none());
        assert!(v.get("model").is_none());
    }
    #[test]
    fn n4_exact_requires_label_shape_structure_and_specs() {
        use crate::{
            engine::{Folder, Sample},
            video::Video,
        };
        let mut report = Report::default();
        let mut folder = Folder {
            path: "Normal".into(),
            ..Folder::default()
        };
        for (token, w, h) in [("A", 3840, 2160), ("B", 1920, 1080), ("C", 2560, 1440)] {
            folder.samples.push(Sample {
                local_name: format!("20251211_184930_01110_N_{token}.MP4"),
                video: Some(Video {
                    file_size_bytes: 100,
                    duration_seconds: 1.0,
                    codec: "h264".into(),
                    width: w,
                    height: h,
                    nominal_frame_rate: None,
                    video_bitrate: None,
                }),
                ..Sample::default()
            });
        }
        report.folders.push(folder);
        let (v, c) = recognize_metadata(Path::new("/Volumes/N4 Pro S"), &report);
        assert_eq!(c.unwrap().id, "vantrue-n4-pro-s");
        assert_eq!(v["channelCount"], 3);
        let text = serde_json::to_string(&v).unwrap();
        assert!(!text.contains("/Volumes/") && !text.contains("20251211"));
        assert!(recognize(Path::new("/Volumes/Untitled"), &report)
            .1
            .is_none());
        report.folders[0].samples[2].video.as_mut().unwrap().width = 1920;
        assert!(recognize_metadata(Path::new("/Volumes/N4 Pro S"), &report)
            .1
            .is_none());
        report.folders[0].samples[0].video = None;
        assert!(recognize_metadata(Path::new("/Volumes/N4 Pro S"), &report)
            .1
            .is_none());
    }
    fn a119_report() -> Report {
        use crate::engine::{Folder, Sample};
        Report {
            folders: ["DCIM/Movie", "DCIM/Parking", "DCIM/Parking/RO"]
                .iter()
                .map(|path| Folder {
                    path: (*path).into(),
                    samples: vec![Sample {
                        local_name: "20300101120000_000001.MP4".into(),
                        ..Sample::default()
                    }],
                    ..Folder::default()
                })
                .collect(),
            ..Report::default()
        }
    }
    #[test]
    fn untitled_shared_viofo_evidence_only_suggests_candidates() {
        let report = a119_report();
        let (value, camera) = recognize(Path::new("/Volumes/Untitled"), &report);
        assert!(camera.is_none());
        assert!(value.get("model").is_none());
        assert!(value.get("channelCount").is_none());
        assert_eq!(value["manufacturer"], "VIOFO");
        let ids: Vec<_> = value["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["id"].as_str().unwrap())
            .collect();
        assert!(ids.contains(&"viofo-a119m-pro"));
        assert!(ids.contains(&"viofo-a119-mini-2"));
        let text = value.to_string();
        assert!(
            !text.contains("20300101") && !text.contains("/Volumes/") && !text.contains("DCIM")
        );
        // Neither a claimed model in renderer JSON nor arbitrary unsupported
        // labels/tags may become native recognition authority.
        let mut injected = serde_json::to_value(&report).unwrap();
        injected["recognizedCameraId"] = serde_json::json!("viofo-a119m-pro");
        let injected: Report = serde_json::from_value(injected).unwrap();
        assert!(injected.recognized_camera_id.is_none());
        for label in [
            "Untitled",
            "VIOFO",
            "A119M Pro9.9_20300101",
            "Unsupported Camera",
        ] {
            assert!(recognize(&Path::new("/Volumes").join(label), &report)
                .1
                .is_none());
        }
    }
    #[test]
    fn validated_a119_model_has_broad_context_not_parking_subtype() {
        let report = a119_report();
        let (_, camera) = recognition_from_stamp(
            Path::new("/Volumes/Untitled"),
            &report,
            &stamp_ocr::Evidence {
                identities: [catalog()
                    .iter()
                    .position(|c| c.id == "viofo-a119m-pro")
                    .unwrap()]
                .into(),
                complete: true,
                attempted: true,
            },
        );
        let camera = camera.unwrap();
        assert_eq!(camera.id, "viofo-a119m-pro");
        for (folder, mode) in [
            ("DCIM/Movie", Some("normal")),
            ("DCIM/Parking", Some("parking")),
            ("DCIM/Parking/RO", Some("parking")),
            ("DCIM/Movie/RO", Some("protected")),
            ("DCIM/Photo", None),
            ("personal/Parking", None),
        ] {
            assert_eq!(
                sample_hints_for_folder(camera, "20300101120000_000001.MP4", folder),
                (Some("front".into()), mode.map(str::to_owned))
            );
            assert_eq!(
                sample_hints_for_folder(camera, "personal.MP4", folder),
                (None, None)
            );
        }
        assert_eq!(
            sample_hints(camera, "20300101120000_000001.MP4"),
            (Some("front".into()), None)
        );
        let mut unrelated = camera.clone();
        unrelated.id = "unsupported-model".into();
        assert_eq!(
            sample_hints_for_folder(&unrelated, "20300101120000_000001.MP4", "DCIM/Parking"),
            (None, None)
        );
    }
    #[test]
    fn arbitrary_model_strings_in_source_are_ignored_and_source_unchanged() {
        use std::{fs, sync::atomic::AtomicBool};
        let temp = tempfile::Builder::new()
            .prefix("recognition-")
            .tempdir_in(std::env::temp_dir().canonicalize().unwrap())
            .unwrap();
        let root = temp.path().join("Untitled");
        fs::create_dir_all(root.join("DCIM/Movie")).unwrap();
        // Synthetic unrecognized bytes, NOT a real camera metadata fixture.
        let file = root.join("DCIM/Movie/20300101120000_000001.MP4");
        let bytes = b"model=VIOFO A119M Pro; model=A119 Mini 2; generic encoder=Novatek";
        fs::write(&file, bytes).unwrap();
        let before = fs::metadata(&file).unwrap();
        let report = crate::engine::scan(&root, &AtomicBool::new(false), |_| {}).unwrap();
        let (value, camera) = recognize(&root, &report);
        assert!(camera.is_none());
        assert!(value.get("model").is_none());
        assert_eq!(fs::read(&file).unwrap(), bytes);
        let after = fs::metadata(&file).unwrap();
        assert_eq!(before.len(), after.len());
        assert_eq!(before.modified().unwrap(), after.modified().unwrap());
        assert!(!serde_json::to_string(&report).unwrap().contains("A119M"));
    }
    #[test]
    fn n4_roles_are_grounded() {
        let c = catalog()
            .iter()
            .find(|c| c.id == "vantrue-n4-pro-s")
            .unwrap();
        assert_eq!(
            sample_hints(c, "20251211_184930_01110_N_B.MP4"),
            (Some("interior".into()), Some("normal".into()))
        );
        assert_eq!(sample_hints(c, "personal_B.MP4"), (None, None));
    }
}
