// SPDX-License-Identifier: AGPL-3.0-only
//! IPC-only editable suggestions. Never attach these fields to exported reports.
//! Identity arguments come from native recognition or the explicit main-unit
//! confirmation adapter, never imported report JSON or arbitrary owner labels.
use crate::{engine::Report, recognition};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::LazyLock,
};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ObservedChannels {
    pub count: Option<usize>,
    pub setup: Option<String>,
    pub roles: Vec<String>,
    pub confidence: &'static str,
    pub reason: &'static str,
}
struct Rule {
    regex: regex::Regex,
    group: Option<usize>,
    channels: BTreeMap<String, String>,
}
struct Profile {
    id: String,
    roles: BTreeSet<String>,
    single_channel: bool,
    rules: Vec<Rule>,
}
static PROFILES: LazyLock<Vec<Profile>> = LazyLock::new(|| {
    let catalog: serde_json::Value =
        serde_json::from_str(include_str!("../assets/camera-catalog.json")).expect("catalog");
    catalog["cameras"]
        .as_array()
        .expect("cameras")
        .iter()
        .map(|c| Profile {
            id: c["id"].as_str().expect("id").into(),
            single_channel: c["channelCount"].as_u64() == Some(1),
            roles: c["channelSetup"]
                .as_str()
                .unwrap_or("")
                .split(" + ")
                .map(str::to_owned)
                .collect(),
            rules: c["patterns"]
                .as_array()
                .expect("patterns")
                .iter()
                .filter_map(|p| {
                    Some(Rule {
                        regex: regex::Regex::new(p["pattern"].as_str()?).ok()?,
                        group: p["channel_group"].as_u64().map(|v| v as usize),
                        channels: p["channels"]
                            .as_object()
                            .map(|m| {
                                m.iter()
                                    .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.into())))
                                    .collect()
                            })
                            .unwrap_or_default(),
                    })
                })
                .collect(),
        })
        .collect()
});
fn role(value: &str) -> Option<&str> {
    match value {
        "parking_front" => Some("front"),
        "parking_rear" => Some("rear"),
        "parking_interior" => Some("interior"),
        "parking_telephoto" => Some("telephoto"),
        "front" | "rear" | "interior" | "telephoto" | "left" | "right" | "primary"
        | "front_telephoto" | "panoramic_front" | "interior_front" | "interior_rear" => Some(value),
        _ => None,
    }
}
// Only use an explicit canonical role map, or a canonical channel capture whose
// literal direction is also supported by that profile's layout. Numeric tokens
// and arbitrary folder names never establish roles. Missing maps remain unknown.
fn rule_role<'a>(p: &'a Profile, r: &'a Rule, c: &regex::Captures<'_>) -> Option<&'a str> {
    let mapped: BTreeSet<_> = if let Some(g) = r.group {
        c.get(g)
            .and_then(|t| r.channels.get(t.as_str()))
            .and_then(|v| role(v))
            .into_iter()
            .collect()
    } else {
        c.iter()
            .skip(1)
            .flatten()
            .filter_map(|t| r.channels.get(t.as_str()))
            .filter_map(|v| role(v))
            .collect()
    };
    if mapped.len() == 1 {
        return mapped.first().copied();
    }
    if !mapped.is_empty() {
        return None;
    }
    let token = c.get(r.group?)?.as_str();
    let direction = match token {
        "F" | "PF" => "front",
        "R" | "PR" => "rear",
        "I" | "PI" => "interior",
        "T" | "PT" => "telephoto",
        _ => return None,
    };
    p.roles.contains(direction).then_some(direction)
}
#[derive(Default)]
struct Evidence {
    roles: BTreeSet<String>,
    candidates: Option<BTreeSet<String>>,
    ambiguous: bool,
    conflict: bool,
}
// Manufacturer-documented BlackVue S (substream) / L (live-event) files
// are alternate encodings of the same source role, not additional cameras.
// This is observation-only; it does not broaden native model recognition.
pub(crate) fn profile_name<'a>(name: &'a str, id: &str) -> std::borrow::Cow<'a, str> {
    static PROXY: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"^\d{8}_\d{6}_[NEMPI][FR][SL]\.mp4$").unwrap());
    if id.starts_with("blackvue-") && name.len() <= 256 && PROXY.is_match(name) {
        let mut original = name.to_owned();
        original.remove(name.len() - 5);
        original.into()
    } else {
        name.into()
    }
}
impl Evidence {
    fn name(&mut self, name: &str, id: Option<&str>) {
        if name.len() > 256 {
            return;
        }
        let mut candidates = BTreeSet::new();
        let mut roles = BTreeSet::new();
        let mut matched = false;
        for p in PROFILES.iter().filter(|p| id.is_none_or(|id| id == p.id)) {
            let name = profile_name(name, &p.id);
            for r in &p.rules {
                let Some(c) = r.regex.captures(&name) else {
                    continue;
                };
                matched = true;
                candidates.insert(p.id.clone());
                let hint = rule_role(p, r, &c).or_else(|| {
                    (p.single_channel && p.roles.len() == 1 && p.roles.contains("front"))
                        .then_some("front")
                });
                if let Some(hint) = hint {
                    roles.insert(hint.to_owned());
                } else {
                    self.ambiguous = true;
                }
            }
        }
        if !matched {
            // A validated identity must not conceal known evidence from another
            // camera; unrelated personal filenames are otherwise ignored.
            if id.is_some()
                && PROFILES.iter().any(|p| {
                    p.rules
                        .iter()
                        .any(|r| r.regex.is_match(&profile_name(name, &p.id)))
                })
            {
                self.conflict = true;
            }
            return;
        }
        if roles.len() > 1 {
            self.conflict = true;
        }
        self.roles.extend(roles);
        self.candidates = Some(match self.candidates.take() {
            None => candidates,
            Some(previous) => previous.intersection(&candidates).cloned().collect(),
        });
        if self.candidates.as_ref().is_some_and(BTreeSet::is_empty) {
            self.conflict = true;
        }
    }
}
pub(crate) fn sample_role(name: &str, id: &str) -> Option<String> {
    let mut e = Evidence::default();
    e.name(name, Some(id));
    (!e.ambiguous && !e.conflict && e.roles.len() == 1)
        .then(|| e.roles.into_iter().next())
        .flatten()
}

/// Channels recorded together, per video basename, from the complete inventory.
/// Dashcams start every channel of one recording within a second or two, so a
/// 1CH clip has no sibling role near its start. Local review suggestion only:
/// incomplete inventories and unresolved roles yield no counts, never a guess.
pub(crate) fn recording_channel_counts(report: &Report) -> BTreeMap<String, usize> {
    const START_TOLERANCE_SECONDS: i64 = 2;
    let mut counts = BTreeMap::new();
    if !report.temporal.complete_for(report) {
        return counts;
    }
    let id = report.recognized_camera_id.as_deref();
    let names: BTreeSet<&str> = report.temporal.names().filter(|n| is_video(n)).collect();
    let mut clips = Vec::new();
    for name in names {
        let mut e = Evidence::default();
        e.name(name, id);
        let Some((start, _)) = crate::mode_evidence::timestamp(name) else {
            return counts;
        };
        if e.ambiguous || e.conflict || e.roles.len() != 1 {
            // One unresolved name could be the missing sibling of any recording.
            return counts;
        }
        clips.push((start, e.roles.into_iter().next().expect("one role"), name));
    }
    clips.sort();
    let mut group: Vec<&(i64, String, &str)> = Vec::new();
    let mut flush = |group: &mut Vec<&(i64, String, &str)>| {
        for clip in group.iter() {
            counts.insert(clip.2.to_owned(), group.len());
        }
        group.clear();
    };
    for clip in &clips {
        if group.first().is_some_and(|first| clip.0 - first.0 > START_TOLERANCE_SECONDS)
            || group.iter().any(|other| other.1 == clip.1)
        {
            flush(&mut group);
        }
        group.push(clip);
    }
    flush(&mut group);
    counts
}

pub(crate) fn is_media(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(_, ext)| {
        matches!(
            ext.to_ascii_lowercase().as_str(),
            "mp4" | "mov" | "m4v" | "avi" | "ts" | "mkv" | "jpg" | "jpeg" | "png"
        )
    })
}
fn is_video(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(_, ext)| {
        matches!(
            ext.to_ascii_lowercase().as_str(),
            "mp4" | "mov" | "m4v" | "avi" | "ts" | "mkv"
        )
    })
}
fn is_photo(name: &str) -> bool {
    name.rsplit_once('.')
        .is_some_and(|(_, ext)| matches!(ext.to_ascii_lowercase().as_str(), "jpg" | "jpeg" | "png"))
}
fn video_count(folder: &crate::engine::Folder) -> u64 {
    folder
        .extensions
        .iter()
        .filter(|(ext, _)| is_video(&format!("x.{ext}")))
        .map(|(_, n)| *n)
        .sum()
}
pub(crate) fn media_count(folder: &crate::engine::Folder) -> u64 {
    folder
        .extensions
        .iter()
        .filter(|(ext, _)| is_media(&format!("x.{ext}")))
        .map(|(ext, n)| {
            let photo = crate::reserved_slot::is_photo_ext(&ext.to_ascii_lowercase());
            n - if photo { folder.reserved_slots.get(ext).copied().unwrap_or(0).min(*n) } else { 0 }
        })
        .sum()
}
// These are generalized templates, NOT original basenames. A template is usable
// only when *every* possible sequence length yields the same grounded role.
// SEQUENCE/unknown deliberately stay unresolved: they erase timestamp structure.
fn template_names(template: &str) -> Vec<String> {
    let stems = [
        ("YYYY_MMDD_HHMMSS_SEQUENCE", "2000_0101_120000_", true),
        ("YYYYMMDD_HHMMSS_SEQUENCE", "20000101_120000_", true),
        ("YYYY_MMDD_HHMMSS", "2000_0101_120000", false),
        ("YYYYMMDD_HHMMSS", "20000101_120000", false),
    ];
    for (stem, digits, variable) in stems {
        if let Some(tail) = template.strip_prefix(stem) {
            if tail.len() > 24 {
                return vec![];
            }
            let max = if variable {
                256usize.saturating_sub(digits.len() + tail.len())
            } else {
                1
            };
            return (1..=max)
                .map(|n| {
                    format!(
                        "{digits}{}{tail}",
                        if variable {
                            "0".repeat(n)
                        } else {
                            String::new()
                        }
                    )
                })
                .collect();
        }
    }
    vec![]
}
/// Native-only API. `None` still permits all-candidate channel consensus without
/// model OCR. A known ID restricts evidence, not the count to its supported max.
/// Imported Report JSON cannot supply recognized_camera_id (serde-skipped).
/// Unknown/contradictory evidence returns no prefill rather than a guessed setup.
pub fn observed_channels(report: &Report, validated_native_id: Option<&str>) -> ObservedChannels {
    let id = validated_native_id.or(report.recognized_camera_id.as_deref());
    let empty = |confidence, reason| ObservedChannels {
        count: None,
        setup: None,
        roles: vec![],
        confidence,
        reason,
    };
    if validated_native_id
        .zip(report.recognized_camera_id.as_deref())
        .is_some_and(|(a, b)| a != b)
    {
        return empty(
            "conflicting",
            "Conflicting native camera identities; no channel suggestion.",
        );
    }
    if id.is_some_and(|id| !recognition::catalog().iter().any(|c| c.id == id)) {
        return empty(
            "unknown",
            "Unknown native camera identity; no channel suggestion.",
        );
    }
    if id == Some(crate::manual_camera::ID) { return crate::manual_camera::channels(report); }
    let mut evidence = Evidence::default();
    let whole_native_names = report.temporal.complete_for(report);
    if whole_native_names {
        for name in report.temporal.names().filter(|name| is_video(name)) {
            evidence.name(name, id);
        }
    }
    let mut templates = BTreeSet::new();
    for folder in &report.folders {
        // Some brands' finite filename shapes are currently erased to `unknown`
        // by the inventory template generator. A capped sample cannot exclude a
        // later incompatible camera/role in those files. Do not invent witnesses.
        if !whole_native_names
            && video_count(folder)
                > folder
                    .samples
                    .iter()
                    .filter(|s| is_video(&s.local_name))
                    .count() as u64
            && folder
                .filename_templates
                .iter()
                .filter(|t| !is_photo(t))
                .any(|t| template_names(t).is_empty())
        {
            return empty("unknown", "Unsampled media has unresolved filename structure; confirm the editable setup manually.");
        }
        for sample in folder.samples.iter().filter(|s| is_video(&s.local_name)) {
            evidence.name(&sample.local_name, id);
            // Native intake consensus remains authoritative for actual samples.
            // Anonymous templates use precompiled catalog rules: invoking the
            // per-sample helper on every generalized witness recompiles regexes.
            let shared =
                crate::intake::sample_hints_for_folder(&sample.local_name, &folder.path, id).0;
            if shared != "unknown" && !evidence.roles.contains(shared) {
                evidence.conflict = true;
            }
        }
        // Fail closed rather than truncate later channel evidence. Check during
        // collection so the exceptional cap also bounds helper allocation.
        for template in folder
            .filename_templates
            .iter()
            .chain(
                folder
                    .metadata_cohorts
                    .iter()
                    .filter(|c| c.file_count > 0)
                    .map(|c| &c.filename_template),
            )
            .filter(|t| !is_photo(t))
        {
            if template.len() > 256 || (!templates.contains(template) && templates.len() == 4096) {
                return empty(
                    "unknown",
                    "Channel evidence limit reached; confirm the editable setup manually.",
                );
            }
            templates.insert(template.clone());
        }
    }
    for template in templates {
        let names = template_names(&template);
        if names.is_empty() {
            continue;
        }
        let mut inferred = Evidence::default();
        let mut usable = true;
        for name in names {
            let mut one = Evidence::default();
            one.name(&name, id);
            evidence.conflict |= one.conflict;
            evidence.ambiguous |= one.ambiguous;
            if one.roles.len() != 1 || one.ambiguous || one.conflict {
                usable = false;
                break;
            }
            inferred.name(&name, id);
        }
        if usable && !inferred.conflict && inferred.roles.len() == 1 {
            evidence.roles.extend(inferred.roles);
            if let Some(candidates) = inferred.candidates {
                evidence.candidates = Some(match evidence.candidates.take() {
                    Some(previous) => previous.intersection(&candidates).cloned().collect(),
                    None => candidates,
                });
            }
        }
    }
    if evidence.conflict
        || evidence.candidates.as_ref().is_some_and(BTreeSet::is_empty)
        || evidence.roles.len() > 5
    {
        return empty(
            "conflicting",
            "Mixed or contradictory known channel evidence; confirm the editable setup manually.",
        );
    }
    if evidence.ambiguous || evidence.roles.is_empty() {
        return empty("unknown", "Filename evidence does not establish an unambiguous channel setup; owner labels, resolutions and folders are not channel evidence.");
    }
    let roles: Vec<_> = [
        "front",
        "panoramic_front",
        "primary",
        "rear",
        "interior",
        "interior_front",
        "interior_rear",
        "telephoto",
        "front_telephoto",
        "left",
        "right",
    ]
    .into_iter()
    .filter(|r| evidence.roles.contains(*r))
    .map(str::to_owned)
    .collect();
    ObservedChannels { count: Some(roles.len()), setup: Some(roles.join(" + ")), roles, confidence: "observed", reason: "Observed distinct filename roles; editable suggestion, not a configured-channel guarantee. Missing clips can undercount; modes, photos and encoding changes do not add channels." }
}

#[cfg(test)]
#[path = "observed_channels_tests.rs"]
mod tests;
