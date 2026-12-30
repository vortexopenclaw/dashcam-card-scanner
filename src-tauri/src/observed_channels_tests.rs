// SPDX-License-Identifier: AGPL-3.0-only
use super::*;
use crate::engine;
use std::sync::atomic::AtomicBool;

fn scan(files: &[(&str, &[u8])]) -> Report {
    let root = tempfile::Builder::new()
        .prefix("unlabeled-card-")
        .tempdir_in(std::env::temp_dir().canonicalize().unwrap())
        .unwrap();
    let mut before = Vec::new();
    for (name, bytes) in files {
        let path = root.path().join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, bytes).unwrap();
        before.push((
            path.clone(),
            std::fs::metadata(path).unwrap().modified().unwrap(),
            {
                use sha2::{Digest, Sha256};
                Sha256::digest(bytes).to_vec()
            },
        ));
    }
    let report = engine::scan(root.path(), &AtomicBool::new(false), |_| {}).unwrap();
    assert_eq!(report.scanned_files, files.len() as u64);
    assert!(report.inventory_complete);
    for (path, mtime, bytes) in before {
        use sha2::{Digest, Sha256};
        assert_eq!(
            Sha256::digest(std::fs::read(&path).unwrap()).to_vec(),
            bytes
        );
        assert_eq!(std::fs::metadata(path).unwrap().modified().unwrap(), mtime);
    }
    report
}
fn result(names: &[&str], id: Option<&str>) -> ObservedChannels {
    observed_channels(
        &scan(
            &names
                .iter()
                .map(|n| (*n, b"metadata unavailable".as_slice()))
                .collect::<Vec<_>>(),
        ),
        id,
    )
}
#[test]
fn normal_parking_roles_are_deduplicated_without_model_ocr() {
    let r = result(
        &[
            "DCIM/Movie/2030_0101_120000_000001F.MP4",
            "DCIM/Movie/2030_0101_120000_000001R.MP4",
            "DCIM/Parking/2030_0101_120000_000001PF.MP4",
            "DCIM/Parking/2030_0101_120000_000001PR.MP4",
        ],
        None,
    );
    assert_eq!(r.count, Some(2));
    assert_eq!(r.setup.as_deref(), Some("front + rear"));
    assert_eq!(r.confidence, "observed");
}
#[test]
fn a329t_front_only_scan_and_export_keep_observation_separate_from_capability() {
    let report = scan(&[
        ("DCIM/Movie/2030_0101_120000_000001F.MP4", b"synthetic"),
        ("DCIM/Movie/RO/2030_0101_120100_000002PF.MP4", b"synthetic"),
        ("DCIM/Photo/2030_0101_120100_000002T.JPG", b"synthetic"),
    ]);
    let observed = observed_channels(&report, Some("viofo-a329t"));
    assert_eq!(observed.count, Some(1));
    assert_eq!(observed.setup.as_deref(), Some("front"));
    let camera = recognition::catalog()
        .iter()
        .find(|c| c.id == "viofo-a329t")
        .unwrap();
    assert_eq!(camera.channel_count, 3);
    let labels = serde_json::from_value(serde_json::json!({
        "manufacturer":"VIOFO", "model":"A329T", "channelSetup":observed.setup,
        "channelCount":observed.count, "firmware":"V2.2_260815", "settings":"",
        "quality":"unknown", "parkingMode":"unknown"
    }))
    .unwrap();
    let review = crate::payload::prepare(&report, &labels).unwrap();
    let public: serde_json::Value = serde_json::from_str(&review.public_json).unwrap();
    let private: serde_json::Value = serde_json::from_str(&review.private_json).unwrap();
    assert_eq!(public["camera"]["model"], "A329T");
    assert_eq!(public["camera"]["firmware"], "V2.2_260815");
    assert_eq!(public["camera"]["channel_setup"], "front");
    assert_eq!(private["owner"]["channelCount"], 1);
    assert!(!review.public_json.contains("A329S"));
}
#[test]
fn known_maximum_is_not_observed_count() {
    assert_eq!(
        result(
            &["DCIM/Movie/2030_0101_120000_000001F.MP4"],
            Some("viofo-t340")
        )
        .count,
        Some(1)
    );
    assert_eq!(
        result(
            &["DCIM/Movie/20300101120000_000001.MP4"],
            Some("viofo-a119m-pro")
        )
        .setup
        .as_deref(),
        Some("front")
    );
    assert_eq!(
        result(&["DCIM/Movie/20300101120000_000001.MP4"], None).count,
        Some(1)
    );
}
#[test]
fn photo_roles_do_not_add_recording_channels_outside_private_video_samples() {
    let mut report = scan(&[
        ("DCIM/Movie/2030_0101_120000_000001F.MP4", b"video"),
        ("DCIM/Photo/2030_0101_120000_000001R.JPG", b"photo"),
        ("DCIM/Photo/2030_0101_120000_000001PI.JPG", b"photo"),
        ("DCIM/Photo/2030_0101_120000_000001PT.JPG", b"photo"),
    ]);
    assert_eq!(
        observed_channels(&report, Some("viofo-t340")).count,
        Some(1)
    );
    // All available anonymous finite evidence still works after private samples
    // are exhausted, independent of sample order and metadata availability.
    for folder in &mut report.folders {
        folder.samples.clear();
    }
    let r = observed_channels(&report, Some("viofo-t340"));
    assert_eq!(r.roles, ["front"]);
    let text = serde_json::to_string(&r).unwrap();
    assert!(!text.contains("DCIM") && !text.contains("2030") && !text.contains("localName"));
    assert_eq!(
        serde_json::to_value(r).unwrap().as_object().unwrap().len(),
        5
    );
}
#[test]
fn abc_roles_require_native_profile_or_all_candidate_consensus() {
    let names = [
        "Normal/20300101_120000_00001_N_A.MP4",
        "Parking/20300101_120000_00001_P_B.MP4",
        "Normal/20300101_120000_00001_N_C.MP4",
    ];
    assert_eq!(
        result(&names, Some("vantrue-n4-pro-s")).roles,
        ["front", "rear", "interior"]
    );
    assert_eq!(result(&names, None).count, None); // N5 and E360 disagree.
}
#[test]
fn conflicts_and_foreign_known_files_do_not_invent_a_setup() {
    let r = result(
        &[
            "DCIM/Movie/2030_0101_120000_000001F.MP4",
            "Normal/20300101_120000_00001_N_A.MP4",
        ],
        None,
    );
    assert_eq!(r.count, None);
    assert_eq!(r.confidence, "conflicting");
    assert_eq!(
        result(
            &["Normal/20300101_120000_00001_N_A.MP4"],
            Some("viofo-t340")
        )
        .confidence,
        "conflicting"
    );
}
#[test]
fn numeric_suffixes_folder_names_owner_labels_and_unknown_ids_are_not_roles() {
    for names in [
        vec!["Front/000001.MP4", "Rear/000002.MP4"],
        vec!["DCIM/Movie/personal.MP4"],
    ] {
        assert_eq!(result(&names, None).count, None);
    }
    assert_eq!(
        result(
            &["DCIM/Movie/2030_0101_120000_000001F.MP4"],
            Some("owner-chosen-model")
        )
        .count,
        None
    );
}
#[test]
fn import_cannot_inject_native_identity() {
    let report = scan(&[("DCIM/Movie/20300101120000_000001.MP4", b"video")]);
    let mut json = serde_json::to_value(&report).unwrap();
    json["recognizedCameraId"] = "viofo-a119m-pro".into();
    json["recognized_camera_id"] = "viofo-a119m-pro".into();
    json["model"] = "A119M Pro".into();
    let imported: Report = serde_json::from_value(json).unwrap();
    assert!(imported.recognized_camera_id.is_none());
    assert_eq!(observed_channels(&imported, None).count, None);
    let mut native = report;
    native.recognized_camera_id = Some("viofo-a119m-pro".into());
    assert_eq!(observed_channels(&native, None).count, Some(1));
    assert_eq!(
        observed_channels(&native, Some("viofo-t340")).confidence,
        "conflicting"
    );
}
#[test]
fn encoding_resolution_and_modes_do_not_add_channels() {
    let small = metadata_fixture(b"avc1", 1920, 30);
    let large = metadata_fixture(b"hvc1", 3840, 60);
    let report = scan(&[
        ("DCIM/Movie/2030_0101_120000_000001F.MP4", &small),
        ("DCIM/Movie/2030_0101_120001_000002F.MP4", &large),
        ("DCIM/Parking/2030_0101_120002_000003PF.MP4", &small),
    ]);
    assert_eq!(report.metadata_coverage.measured_files, 3);
    assert_eq!(report.metadata_coverage.cohort_count, 3);
    assert_eq!(observed_channels(&report, None).count, Some(1));
}
// Metadata-only BMFF, not decodable footage or hardware validation.
fn metadata_fixture(codec: &[u8; 4], width: u16, fps: u32) -> Vec<u8> {
    fn boxed(tag: &[u8; 4], body: Vec<u8>) -> Vec<u8> {
        let mut bytes = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        bytes.extend(tag);
        bytes.extend(body);
        bytes
    }
    let mut mdhd = vec![0; 24];
    mdhd[12..16].copy_from_slice(&1000u32.to_be_bytes());
    mdhd[16..20].copy_from_slice(&1000u32.to_be_bytes());
    let mut hdlr = vec![0; 12];
    hdlr[8..12].copy_from_slice(b"vide");
    let mut entry = vec![0; 78];
    entry[24..26].copy_from_slice(&width.to_be_bytes());
    entry[26..28].copy_from_slice(&1080u16.to_be_bytes());
    let mut stsd = vec![0, 0, 0, 0, 0, 0, 0, 1];
    stsd.extend(boxed(codec, entry));
    let mut stsz = vec![0; 4];
    stsz.extend(1u32.to_be_bytes());
    stsz.extend(fps.to_be_bytes());
    let mut stbl = boxed(b"stsd", stsd);
    stbl.extend(boxed(b"stsz", stsz));
    let mut mdia = boxed(b"mdhd", mdhd);
    mdia.extend(boxed(b"hdlr", hdlr));
    mdia.extend(boxed(b"minf", boxed(b"stbl", stbl)));
    let mut bytes = boxed(b"moov", boxed(b"trak", boxed(b"mdia", mdia)));
    bytes.extend(boxed(b"mdat", vec![0; fps as usize]));
    bytes
}
#[test]
fn whole_card_evidence_survives_the_64_sample_budget() {
    let bytes = metadata_fixture(b"avc1", 1920, 30);
    let mut names: Vec<_> = (0..80)
        .map(|i| format!("private-{i}/2030_0101_120000_000001F.MP4"))
        .collect();
    names.extend([
        "last/2030_0101_120000_000001R.MP4".into(),
        "photo/2030_0101_120000_000001PT.JPG".into(),
    ]);
    let report = scan(
        &names
            .iter()
            .map(|n| (n.as_str(), bytes.as_slice()))
            .collect::<Vec<_>>(),
    );
    assert_eq!(report.metadata_coverage.measured_files, 81);
    assert!(report.sampled_files <= 64);
    assert_eq!(
        observed_channels(&report, Some("viofo-t340")).roles,
        ["front", "rear"]
    );
}
#[test]
fn missing_and_partial_inventory_is_labeled_observed() {
    let mut report = scan(&[("DCIM/Movie/2030_0101_120000_000001R.MP4", b"video")]);
    report.inventory_complete = false;
    report.limited = true;
    let r = observed_channels(&report, Some("viofo-t340"));
    assert_eq!(r.count, Some(1));
    assert_eq!(r.setup.as_deref(), Some("rear"));
    assert!(r.reason.contains("undercount"));
}
#[test]
fn deterministic_five_role_bound_and_limit_fail_closed() {
    let mut report = Report::default();
    report.folders.push(engine::Folder {
        filename_templates: (0..4097).map(|i| format!("unknown-{i}")).collect(),
        ..Default::default()
    });
    let r = observed_channels(&report, None);
    assert_eq!(r.count, None);
    assert!(r.reason.contains("limit"));
    assert_eq!(r, observed_channels(&report, None));
}
#[test]
fn blackvue_proxy_and_live_files_share_grounded_roles() {
    for id in [None, Some("blackvue-elite-9")] {
        let r = result(
            &[
                "BlackVue/Record/20300101_120000_NF.mp4",
                "BlackVue/Record/20300101_120000_NFS.mp4",
                "BlackVue/Record/20300101_120000_PRL.mp4",
            ],
            id,
        );
        assert_eq!(r.roles, ["front", "rear"]);
    }
    assert_eq!(
        result(
            &["BlackVue/Record/20300101_120000_PFS.mp4"],
            Some("viofo-t340")
        )
        .count,
        None
    );
    assert_eq!(
        result(&["BlackVue/Record/20300101_120000_PFX.mp4"], None).count,
        None
    );
}
#[test]
fn thinkware_roles_work_with_and_without_native_identity() {
    for id in [None, Some("thinkware-arc-700")] {
        let r = result(
            &[
                "cont_rec/REC_20300101_120000_F.MP4",
                "parking_rec/REC_20300101_120000_R.MP4",
            ],
            id,
        );
        assert_eq!(r.roles, ["front", "rear"]);
    }
}
#[test]
fn same_role_from_incompatible_models_is_not_one_camera() {
    let r = result(
        &[
            "DCIM/Movie/20300101120000_000001.MP4",
            "BlackVue/Record/20300101_120000_NF.mp4",
        ],
        None,
    );
    assert_eq!(r.count, None);
    assert_eq!(r.confidence, "conflicting");
}
#[test]
fn opaque_unsampled_late_channels_do_not_produce_false_single_count() {
    let mut names: Vec<_> = (0..80)
        .map(|i| format!("cont_rec/REC_20300101_120000{i:02}_F.MP4"))
        .collect();
    // Use valid per-second names; every filename template is currently unknown.
    for (i, name) in names.iter_mut().enumerate() {
        *name = format!("cont_rec/REC_20300101_12{:02}{:02}_F.MP4", i / 60, i % 60);
    }
    names.push("cont_rec/REC_20300101_130000_R.MP4".into());
    let mut report = scan(
        &names
            .iter()
            .map(|n| (n.as_str(), b"video".as_slice()))
            .collect::<Vec<_>>(),
    );
    assert!(report.sampled_files <= 64);
    assert_eq!(
        observed_channels(&report, Some("thinkware-arc-700")).count,
        Some(2)
    );
    report.temporal = Default::default();
    let r = observed_channels(&report, Some("thinkware-arc-700"));
    assert_eq!(r.count, None);
    assert!(r.reason.contains("Unsampled"));
}

#[test]
fn recordings_report_how_many_channels_started_together() {
    let counts = |names: &[&str]| {
        recording_channel_counts(&scan(
            &names
                .iter()
                .map(|n| (*n, b"metadata unavailable".as_slice()))
                .collect::<Vec<_>>(),
        ))
    };
    let c = counts(&[
        // 1CH driving and parking.
        "DCIM/Movie/2030_0101_120000_000001F.MP4",
        "DCIM/Movie/2030_0101_120100_000002F.MP4",
        "DCIM/Movie/Parking/2030_0101_130000_000003PF.MP4",
        // 3CH; the rear file starts a second late.
        "DCIM/Movie/2030_0102_120000_000004F.MP4",
        "DCIM/Movie/2030_0102_120000_000005I.MP4",
        "DCIM/Movie/2030_0102_120001_000006R.MP4",
        // Back-to-back short 2CH clips are separate recordings.
        "DCIM/Movie/Parking/2030_0103_120000_000007PF.MP4",
        "DCIM/Movie/Parking/2030_0103_120000_000008PR.MP4",
        "DCIM/Movie/Parking/2030_0103_120002_000009PF.MP4",
        "DCIM/Movie/Parking/2030_0103_120002_000010PR.MP4",
    ]);
    let n = |name: &str| c.get(name).copied();
    assert_eq!(n("2030_0101_120000_000001F.MP4"), Some(1));
    assert_eq!(n("2030_0101_130000_000003PF.MP4"), Some(1));
    for name in ["2030_0102_120000_000004F.MP4", "2030_0102_120000_000005I.MP4", "2030_0102_120001_000006R.MP4"] {
        assert_eq!(n(name), Some(3), "{name}");
    }
    assert_eq!(n("2030_0103_120000_000007PF.MP4"), Some(2));
    assert_eq!(n("2030_0103_120002_000010PR.MP4"), Some(2));
    // An unresolved video could be a missing sibling, so nothing is claimed.
    assert!(counts(&["DCIM/Movie/2030_0101_120000_000001F.MP4", "DCIM/Movie/personal.MP4"]).is_empty());
}
