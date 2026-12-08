use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use fast_image_resize as fir;
use fast_image_resize::images::Image as FirImage;
use image::DynamicImage;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tract_onnx::prelude::*;

const TARGET_WIDTH: u32 = 640;
const TARGET_HEIGHT: u32 = 480;
const DEFAULT_CONF_THRESHOLD: f32 = 0.70;
const DEFAULT_IOU_THRESHOLD: f32 = 0.30;
const TOP_K_CANDIDATES: usize = 1000;
const MAX_FACES: usize = 100;
const MIN_BOX_SIDE_PX: f32 = 2.0;
const REMOTE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_IMAGE_SOURCE_BYTES: usize = 64 * 1024 * 1024;

type RunnableUltraFace =
    SimplePlan<TypedFact, Box<dyn TypedOp>, Graph<TypedFact, Box<dyn TypedOp>>>;

static ULTRAFACE_MODEL: OnceLock<RunnableUltraFace> = OnceLock::new();

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedFaceBox {
    pub id: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub norm_x: f32,
    pub norm_y: f32,
    pub norm_w: f32,
    pub norm_h: f32,
    pub confidence: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceDetectionOutput {
    pub image_width: u32,
    pub image_height: u32,
    pub faces: Vec<DetectedFaceBox>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct LetterboxTransform {
    pub orig_w: u32,
    pub orig_h: u32,
    pub scale: f32,
    pub new_w: u32,
    pub new_h: u32,
    pub pad_x: u32,
    pub pad_y: u32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct RawFaceCandidate {
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
    pub score: f32,
}

pub(crate) fn compute_letterbox_transform(orig_w: u32, orig_h: u32) -> LetterboxTransform {
    let safe_w = orig_w.max(1);
    let safe_h = orig_h.max(1);
    let scale = f32::min(
        TARGET_WIDTH as f32 / safe_w as f32,
        TARGET_HEIGHT as f32 / safe_h as f32,
    );
    let new_w = ((safe_w as f32 * scale).round() as u32).clamp(1, TARGET_WIDTH);
    let new_h = ((safe_h as f32 * scale).round() as u32).clamp(1, TARGET_HEIGHT);
    let pad_x = (TARGET_WIDTH - new_w) / 2;
    let pad_y = (TARGET_HEIGHT - new_h) / 2;
    LetterboxTransform {
        orig_w: safe_w,
        orig_h: safe_h,
        scale,
        new_w,
        new_h,
        pad_x,
        pad_y,
    }
}

pub(crate) fn map_letterbox_normalized_box_to_original(
    norm_box: [f32; 4],
    transform: &LetterboxTransform,
) -> Option<(f32, f32, f32, f32)> {
    if norm_box.iter().any(|v| !v.is_finite()) || transform.scale <= 0.0 {
        return None;
    }
    let orig_w = transform.orig_w as f32;
    let orig_h = transform.orig_h as f32;
    let pad_x = transform.pad_x as f32;
    let pad_y = transform.pad_y as f32;

    let bx1 = ((norm_box[0] * TARGET_WIDTH as f32 - pad_x) / transform.scale).clamp(0.0, orig_w);
    let by1 = ((norm_box[1] * TARGET_HEIGHT as f32 - pad_y) / transform.scale).clamp(0.0, orig_h);
    let bx2 = ((norm_box[2] * TARGET_WIDTH as f32 - pad_x) / transform.scale).clamp(0.0, orig_w);
    let by2 = ((norm_box[3] * TARGET_HEIGHT as f32 - pad_y) / transform.scale).clamp(0.0, orig_h);

    let width = bx2 - bx1;
    let height = by2 - by1;
    if width < MIN_BOX_SIDE_PX || height < MIN_BOX_SIDE_PX {
        return None;
    }
    Some((bx1, by1, bx2, by2))
}

pub(crate) fn box_iou(a: &RawFaceCandidate, b: &RawFaceCandidate) -> f32 {
    let inter_x1 = a.x1.max(b.x1);
    let inter_y1 = a.y1.max(b.y1);
    let inter_x2 = a.x2.min(b.x2);
    let inter_y2 = a.y2.min(b.y2);

    let inter_w = (inter_x2 - inter_x1).max(0.0);
    let inter_h = (inter_y2 - inter_y1).max(0.0);
    let inter_area = inter_w * inter_h;
    if inter_area <= 0.0 {
        return 0.0;
    }

    let area_a = (a.x2 - a.x1).max(0.0) * (a.y2 - a.y1).max(0.0);
    let area_b = (b.x2 - b.x1).max(0.0) * (b.y2 - b.y1).max(0.0);
    let union_area = area_a + area_b - inter_area;
    if union_area <= 0.0 {
        0.0
    } else {
        inter_area / union_area
    }
}

pub(crate) fn hard_nms(
    mut candidates: Vec<RawFaceCandidate>,
    iou_threshold: f32,
) -> Vec<RawFaceCandidate> {
    candidates.sort_by(|a, b| b.score.total_cmp(&a.score));
    if candidates.len() > TOP_K_CANDIDATES {
        candidates.truncate(TOP_K_CANDIDATES);
    }

    let mut kept: Vec<RawFaceCandidate> = Vec::new();
    for candidate in candidates {
        if kept
            .iter()
            .all(|existing| box_iou(existing, &candidate) <= iou_threshold)
        {
            kept.push(candidate);
            if kept.len() >= MAX_FACES {
                break;
            }
        }
    }
    kept
}

fn composite_rgb_over_black(img: &DynamicImage) -> Vec<u8> {
    let rgba = img.to_rgba8();
    let mut rgb = Vec::with_capacity((rgba.width() as usize) * (rgba.height() as usize) * 3);
    for pixel in rgba.pixels() {
        let alpha = pixel[3] as u32;
        if alpha == 255 {
            rgb.push(pixel[0]);
            rgb.push(pixel[1]);
            rgb.push(pixel[2]);
        } else if alpha == 0 {
            rgb.extend_from_slice(&[0, 0, 0]);
        } else {
            rgb.push(((pixel[0] as u32 * alpha + 127) / 255) as u8);
            rgb.push(((pixel[1] as u32 * alpha + 127) / 255) as u8);
            rgb.push(((pixel[2] as u32 * alpha + 127) / 255) as u8);
        }
    }
    rgb
}

fn build_letterboxed_nchw_tensor(
    img: &DynamicImage,
) -> Result<(Tensor, LetterboxTransform), String> {
    let orig_w = img.width();
    let orig_h = img.height();
    if orig_w == 0 || orig_h == 0 {
        return Err("Input image has zero width or height.".to_string());
    }

    let transform = compute_letterbox_transform(orig_w, orig_h);
    let src_rgb = composite_rgb_over_black(img);
    let src_fir = FirImage::from_vec_u8(orig_w, orig_h, src_rgb, fir::PixelType::U8x3)
        .map_err(|error| format!("Failed to wrap source RGB image for resize: {error}"))?;
    let mut dst_fir = FirImage::new(transform.new_w, transform.new_h, fir::PixelType::U8x3);

    let mut resizer = fir::Resizer::new();
    let options = fir::ResizeOptions::new()
        .resize_alg(fir::ResizeAlg::Convolution(fir::FilterType::Bilinear));
    resizer
        .resize(&src_fir, &mut dst_fir, Some(&options))
        .map_err(|error| format!("Failed to bilinear-resize image for face detection: {error}"))?;
    let resized_rgb = dst_fir.into_vec();

    let mut canvas_rgb = vec![0u8; (TARGET_WIDTH as usize) * (TARGET_HEIGHT as usize) * 3];
    let row_bytes = (transform.new_w as usize) * 3;
    for y in 0..transform.new_h {
        let src_offset = (y as usize) * row_bytes;
        let dst_y = (transform.pad_y + y) as usize;
        let dst_offset = (dst_y * (TARGET_WIDTH as usize) + (transform.pad_x as usize)) * 3;
        canvas_rgb[dst_offset..dst_offset + row_bytes]
            .copy_from_slice(&resized_rgb[src_offset..src_offset + row_bytes]);
    }

    let plane_len = (TARGET_WIDTH as usize) * (TARGET_HEIGHT as usize);
    let mut nchw = vec![0.0f32; 3 * plane_len];
    for idx in 0..plane_len {
        let base = idx * 3;
        nchw[idx] = (canvas_rgb[base] as f32 - 127.0) / 128.0;
        nchw[plane_len + idx] = (canvas_rgb[base + 1] as f32 - 127.0) / 128.0;
        nchw[2 * plane_len + idx] = (canvas_rgb[base + 2] as f32 - 127.0) / 128.0;
    }

    let array = tract_ndarray::Array4::from_shape_vec(
        (1, 3, TARGET_HEIGHT as usize, TARGET_WIDTH as usize),
        nchw,
    )
    .map_err(|error| format!("Failed to shape UltraFace input tensor: {error}"))?;

    Ok((array.into_tensor(), transform))
}

pub(crate) fn resolve_ultraface_model_path(app: Option<&AppHandle>) -> Result<PathBuf, String> {
    let rel_with_resources = Path::new("resources")
        .join("models")
        .join("ultraface-rfb-640")
        .join("version-RFB-640.onnx");
    let rel_direct = Path::new("models")
        .join("ultraface-rfb-640")
        .join("version-RFB-640.onnx");

    let mut candidates = Vec::new();
    if let Some(app) = app {
        if let Ok(resource_dir) = app.path().resource_dir() {
            candidates.push(resource_dir.join(&rel_with_resources));
            candidates.push(resource_dir.join(&rel_direct));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(&rel_with_resources));
            candidates.push(dir.join(&rel_direct));
        }
    }
    candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join(&rel_with_resources));

    for candidate in candidates {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }

    Err("Bundled UltraFace ONNX model (resources/models/ultraface-rfb-640/version-RFB-640.onnx) was not found.".to_string())
}

fn compile_ultraface_model(model_path: &Path) -> Result<RunnableUltraFace, String> {
    tract_onnx::onnx()
        .model_for_path(model_path)
        .map_err(|error| {
            format!(
                "Failed to load UltraFace ONNX model '{}': {error}",
                model_path.display()
            )
        })?
        .into_optimized()
        .map_err(|error| format!("Failed to optimize UltraFace ONNX graph: {error}"))?
        .into_runnable()
        .map_err(|error| format!("Failed to compile runnable UltraFace plan: {error}"))
}

fn get_or_init_ultraface_model(
    app: Option<&AppHandle>,
) -> Result<&'static RunnableUltraFace, String> {
    if let Some(model) = ULTRAFACE_MODEL.get() {
        return Ok(model);
    }
    let path = resolve_ultraface_model_path(app)?;
    let compiled = compile_ultraface_model(&path)?;
    let _ = ULTRAFACE_MODEL.set(compiled);
    ULTRAFACE_MODEL
        .get()
        .ok_or_else(|| "Failed to access cached UltraFace model.".to_string())
}

pub fn detect_faces_in_dynamic_image(
    img: &DynamicImage,
    conf_threshold: f32,
    iou_threshold: f32,
) -> Result<FaceDetectionOutput, String> {
    let model = get_or_init_ultraface_model(None)?;
    let (tensor, transform) = build_letterboxed_nchw_tensor(img)?;

    let outputs = model
        .run(tvec!(tensor.into()))
        .map_err(|error| format!("UltraFace ONNX inference failed: {error}"))?;
    if outputs.len() < 2 {
        return Err(format!(
            "UltraFace model returned {} outputs; expected 2 (scores, boxes).",
            outputs.len()
        ));
    }

    let scores_view = outputs[0]
        .to_array_view::<f32>()
        .map_err(|error| format!("Failed to read UltraFace scores tensor: {error}"))?;
    let boxes_view = outputs[1]
        .to_array_view::<f32>()
        .map_err(|error| format!("Failed to read UltraFace boxes tensor: {error}"))?;

    let scores_slice = scores_view
        .as_slice()
        .ok_or_else(|| "UltraFace scores tensor is not contiguous.".to_string())?;
    let boxes_slice = boxes_view
        .as_slice()
        .ok_or_else(|| "UltraFace boxes tensor is not contiguous.".to_string())?;

    let anchor_count = (scores_slice.len() / 2).min(boxes_slice.len() / 4);
    let mut candidates = Vec::new();

    for i in 0..anchor_count {
        let face_score = scores_slice[i * 2 + 1];
        if !face_score.is_finite() || face_score < conf_threshold {
            continue;
        }
        let norm_box = [
            boxes_slice[i * 4],
            boxes_slice[i * 4 + 1],
            boxes_slice[i * 4 + 2],
            boxes_slice[i * 4 + 3],
        ];
        if let Some((x1, y1, x2, y2)) =
            map_letterbox_normalized_box_to_original(norm_box, &transform)
        {
            candidates.push(RawFaceCandidate {
                x1,
                y1,
                x2,
                y2,
                score: face_score,
            });
        }
    }

    let kept = hard_nms(candidates, iou_threshold);
    let orig_w_f = transform.orig_w as f32;
    let orig_h_f = transform.orig_h as f32;

    let faces = kept
        .into_iter()
        .enumerate()
        .map(|(idx, cand)| {
            let width = cand.x2 - cand.x1;
            let height = cand.y2 - cand.y1;
            DetectedFaceBox {
                id: format!("face-{}", idx + 1),
                x: cand.x1,
                y: cand.y1,
                width,
                height,
                norm_x: (cand.x1 / orig_w_f).clamp(0.0, 1.0),
                norm_y: (cand.y1 / orig_h_f).clamp(0.0, 1.0),
                norm_w: (width / orig_w_f).clamp(0.0, 1.0),
                norm_h: (height / orig_h_f).clamp(0.0, 1.0),
                confidence: cand.score,
            }
        })
        .collect();

    Ok(FaceDetectionOutput {
        image_width: transform.orig_w,
        image_height: transform.orig_h,
        faces,
    })
}

fn decode_url_file_path(raw_tail: &str) -> Result<PathBuf, String> {
    let without_query = raw_tail.split(['?', '#']).next().unwrap_or(raw_tail);
    let decoded = urlencoding::decode(without_query)
        .map_err(|error| format!("Invalid percent-encoded file path: {error}"))?
        .into_owned();
    #[cfg(windows)]
    {
        let stripped = decoded
            .strip_prefix('/')
            .filter(|rest| rest.as_bytes().get(1) == Some(&b':'))
            .unwrap_or(&decoded);
        return Ok(PathBuf::from(stripped));
    }
    #[cfg(not(windows))]
    {
        if decoded.starts_with('/') {
            Ok(PathBuf::from(decoded))
        } else {
            Ok(PathBuf::from(format!("/{decoded}")))
        }
    }
}

async fn load_image_bytes_from_source(source: &str) -> Result<Vec<u8>, String> {
    let trimmed = source.trim();
    if trimmed.is_empty() {
        return Err("Image source cannot be empty.".to_string());
    }

    if let Some(rest) = trimmed.strip_prefix("data:") {
        let (meta, payload) = rest
            .split_once(',')
            .ok_or_else(|| "Malformed data URL: missing comma separator.".to_string())?;
        if !meta.to_ascii_lowercase().contains(";base64") {
            return Err("Data URL image source must use base64 encoding.".to_string());
        }
        let bytes = STANDARD
            .decode(payload.trim())
            .map_err(|error| format!("Invalid base64 image data URL: {error}"))?;
        if bytes.is_empty() || bytes.len() > MAX_IMAGE_SOURCE_BYTES {
            return Err("Decoded data URL image size is out of bounds.".to_string());
        }
        return Ok(bytes);
    }

    for prefix in [
        "asset://localhost/",
        "http://asset.localhost/",
        "https://asset.localhost/",
    ] {
        if let Some(tail) = trimmed.strip_prefix(prefix) {
            let path = decode_url_file_path(tail)?;
            return tokio::fs::read(&path).await.map_err(|error| {
                format!("Failed to read asset image '{}': {error}", path.display())
            });
        }
    }

    if let Some(tail) = trimmed.strip_prefix("file://") {
        let tail = tail.strip_prefix("localhost").unwrap_or(tail);
        let path = decode_url_file_path(tail)?;
        return tokio::fs::read(&path).await.map_err(|error| {
            format!("Failed to read file:// image '{}': {error}", path.display())
        });
    }

    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        let client = reqwest::Client::builder()
            .timeout(REMOTE_DOWNLOAD_TIMEOUT)
            .build()
            .map_err(|error| format!("Failed to create HTTP image client: {error}"))?;
        let resp = client
            .get(trimmed)
            .header(
                "Accept",
                "image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8",
            )
            .send()
            .await
            .map_err(|error| format!("Failed to fetch remote image: {error}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "Remote image request returned HTTP {}.",
                resp.status()
            ));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|error| format!("Failed to read remote image body: {error}"))?
            .to_vec();
        if bytes.is_empty() || bytes.len() > MAX_IMAGE_SOURCE_BYTES {
            return Err("Remote image size is out of bounds.".to_string());
        }
        return Ok(bytes);
    }

    tokio::fs::read(Path::new(trimmed))
        .await
        .map_err(|error| format!("Failed to read local image '{}': {error}", trimmed))
}

#[tauri::command]
pub async fn detect_image_faces(
    app: AppHandle,
    source: String,
    conf_threshold: Option<f32>,
    iou_threshold: Option<f32>,
) -> Result<FaceDetectionOutput, String> {
    let _ = get_or_init_ultraface_model(Some(&app))?;
    let bytes = load_image_bytes_from_source(&source).await?;
    let conf = conf_threshold
        .unwrap_or(DEFAULT_CONF_THRESHOLD)
        .clamp(0.05, 0.99);
    let iou = iou_threshold
        .unwrap_or(DEFAULT_IOU_THRESHOLD)
        .clamp(0.01, 0.95);

    tokio::task::spawn_blocking(move || {
        let decoded = image::load_from_memory(&bytes)
            .map_err(|error| format!("Failed to decode image for face detection: {error}"))?;
        detect_faces_in_dynamic_image(&decoded, conf, iou)
    })
    .await
    .map_err(|error| format!("Face detection worker failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba, RgbaImage};
    use std::io::Cursor;

    #[test]
    fn hard_nms_suppresses_overlapping_lower_score_boxes_and_keeps_distinct_faces() {
        let candidates = vec![
            RawFaceCandidate {
                x1: 100.0,
                y1: 100.0,
                x2: 200.0,
                y2: 220.0,
                score: 0.82,
            },
            RawFaceCandidate {
                x1: 104.0,
                y1: 102.0,
                x2: 202.0,
                y2: 218.0,
                score: 0.96,
            },
            RawFaceCandidate {
                x1: 360.0,
                y1: 90.0,
                x2: 450.0,
                y2: 200.0,
                score: 0.79,
            },
        ];

        let kept = hard_nms(candidates, 0.30);
        assert_eq!(kept.len(), 2);
        assert!((kept[0].score - 0.96).abs() < 1e-6);
        assert!((kept[1].score - 0.79).abs() < 1e-6);
    }

    #[test]
    fn letterbox_inverse_mapping_recovers_exact_original_image_coordinates() {
        let transform = compute_letterbox_transform(1920, 1080);
        assert!((transform.scale - (640.0 / 1920.0)).abs() < 1e-6);
        assert_eq!(transform.new_w, 640);
        assert_eq!(transform.new_h, 360);
        assert_eq!(transform.pad_x, 0);
        assert_eq!(transform.pad_y, 60);

        let orig_x1 = 480.0f32;
        let orig_y1 = 270.0f32;
        let orig_x2 = 960.0f32;
        let orig_y2 = 810.0f32;

        let norm_box = [
            (orig_x1 * transform.scale + transform.pad_x as f32) / 640.0,
            (orig_y1 * transform.scale + transform.pad_y as f32) / 480.0,
            (orig_x2 * transform.scale + transform.pad_x as f32) / 640.0,
            (orig_y2 * transform.scale + transform.pad_y as f32) / 480.0,
        ];

        let (rx1, ry1, rx2, ry2) =
            map_letterbox_normalized_box_to_original(norm_box, &transform).unwrap();
        assert!((rx1 - orig_x1).abs() < 0.05);
        assert!((ry1 - orig_y1).abs() < 0.05);
        assert!((rx2 - orig_x2).abs() < 0.05);
        assert!((ry2 - orig_y2).abs() < 0.05);
    }

    #[tokio::test]
    async fn real_ultraface_rfb_640_onnx_runs_end_to_end_on_synthetic_image_and_data_url() {
        let width = 1280u32;
        let height = 720u32;
        let mut img = RgbaImage::from_pixel(width, height, Rgba([24, 28, 36, 255]));
        for y in 200..420 {
            for x in 520..700 {
                img.put_pixel(x, y, Rgba([218, 180, 152, 255]));
            }
        }
        let dyn_img = DynamicImage::ImageRgba8(img);

        let output = detect_faces_in_dynamic_image(&dyn_img, 0.70, 0.30)
            .expect("UltraFace ONNX inference succeeds");
        assert_eq!(output.image_width, width);
        assert_eq!(output.image_height, height);
        for face in &output.faces {
            assert!(face.confidence >= 0.70 && face.confidence <= 1.0);
            assert!(face.x >= 0.0 && face.y >= 0.0);
            assert!(face.width >= 2.0 && face.height >= 2.0);
            assert!(face.norm_x >= 0.0 && face.norm_x <= 1.0);
            assert!(face.norm_y >= 0.0 && face.norm_y <= 1.0);
        }

        let mut png_bytes = Cursor::new(Vec::new());
        dyn_img.write_to(&mut png_bytes, ImageFormat::Png).unwrap();
        let data_url = format!(
            "data:image/png;base64,{}",
            STANDARD.encode(png_bytes.into_inner())
        );
        let loaded_bytes = load_image_bytes_from_source(&data_url).await.unwrap();
        let decoded = image::load_from_memory(&loaded_bytes).unwrap();
        assert_eq!(decoded.width(), width);
        assert_eq!(decoded.height(), height);
    }
}
