
const RGBA: usize = 4;
const ARROW_HEIGHT_RATIO: f64 = 0.6;
const ARROW_MAX_WIDTH_CSS_PX: f64 = 8.0;
const BP_COORDINATE_CHUNK_SIZE: f64 = 4096.0;
const GLYPH_STRIDE_BYTES: usize = 12 * 4;
const SUBPIXEL_MIN_WIDTH_PX: f64 = 1.0;
const SUBPIXEL_ALPHA_GAMMA: f64 = 0.22;
const SUBPIXEL_MIN_ALPHA_SCALE: f64 = 0.0;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn js_pow(base: f64, exponent: f64) -> f64;
}

#[cfg(target_arch = "wasm32")]
fn pow(base: f64, exponent: f64) -> f64 {
    unsafe { js_pow(base, exponent) }
}

#[cfg(not(target_arch = "wasm32"))]
fn pow(base: f64, exponent: f64) -> f64 {
    base.powf(exponent)
}

fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

fn js_min(a: f64, b: f64) -> f64 {
    if a < b {
        a
    } else if b < a {
        b
    } else if a.is_sign_negative() {
        a
    } else {
        b
    }
}

fn js_max(a: f64, b: f64) -> f64 {
    if a > b {
        a
    } else if b > a {
        b
    } else if a.is_sign_positive() {
        a
    } else {
        b
    }
}

fn clamp01(value: f64) -> f64 {
    js_max(0.0, js_min(1.0, value))
}

pub struct Surface {
    pub tile_physical_width_px: f64,
    pub guard_px: f64,
    pub dpr: f64,
    pub lane_row_stride_px: f64,
    pub lane_row_tail_gutter_px: f64,
    pub width_px: usize,
    pub height_px: usize,
}

pub struct Partition {
    pub first_instance: usize,
    pub min_start_bp: f64,
    pub max_end_bp: f64,
    pub lane_prefix_offset: usize,
    pub lane_prefix_count: usize,
}

pub struct Cell {
    pub tile_span_bp: f64,
    pub nominal_start_bp: f64,
    pub nominal_end_bp_exclusive: f64,
    pub first_lane_row: usize,
    pub source_lane_row_count: usize,
}

pub struct Sections<'a> {
    pub payload: &'a [u8],
    pub glyph_offset: usize,
    pub glyph_count: usize,
    pub prefix_offset: usize,
    pub prefix_count: usize,
    pub max_primitive_span_bp: f64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum RasterError {
    PrefixOutOfRange,
    GlyphOutOfRange,
    RoleOutOfRange,
    InvalidBufferSize,
}

struct Glyph {
    start_bp: f64,
    end_bp: f64,
    half_h: f64,
    dir_sign: f64,
    color: [f64; 4],
}

fn f32_at(record: &[u8], offset: usize) -> f64 {
    let bytes: [u8; 4] = record[offset..offset + 4].try_into().unwrap_or([0; 4]);
    f32::from_le_bytes(bytes) as f64
}

impl Sections<'_> {
    fn prefix(&self, index: usize) -> Result<usize, RasterError> {
        if index >= self.prefix_count {
            return Err(RasterError::PrefixOutOfRange);
        }
        let at = index
            .checked_mul(4)
            .and_then(|offset| self.prefix_offset.checked_add(offset))
            .ok_or(RasterError::PrefixOutOfRange)?;
        let end = at.checked_add(4).ok_or(RasterError::PrefixOutOfRange)?;
        let bytes = self
            .payload
            .get(at..end)
            .ok_or(RasterError::PrefixOutOfRange)?;
        Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize)
    }

    fn record(&self, record: usize) -> Result<&[u8], RasterError> {
        if record >= self.glyph_count {
            return Err(RasterError::GlyphOutOfRange);
        }
        let base = record
            .checked_mul(GLYPH_STRIDE_BYTES)
            .and_then(|offset| self.glyph_offset.checked_add(offset))
            .ok_or(RasterError::GlyphOutOfRange)?;
        let end = base
            .checked_add(GLYPH_STRIDE_BYTES)
            .ok_or(RasterError::GlyphOutOfRange)?;
        self.payload
            .get(base..end)
            .ok_or(RasterError::GlyphOutOfRange)
    }

    fn glyph_start_bp(&self, record: usize) -> Result<f64, RasterError> {
        let r = self.record(record)?;
        Ok(f32_at(r, 0) * BP_COORDINATE_CHUNK_SIZE + f32_at(r, 4))
    }

    fn glyph(&self, record: usize) -> Result<Glyph, RasterError> {
        let p = self.record(record)?;
        let base = 0;
        Ok(Glyph {
            start_bp: f32_at(p, base) * BP_COORDINATE_CHUNK_SIZE + f32_at(p, base + 4),
            end_bp: f32_at(p, base + 8) * BP_COORDINATE_CHUNK_SIZE + f32_at(p, base + 12),
            half_h: f32_at(p, base + 20),
            dir_sign: f32_at(p, base + 24),
            color: [
                f32_at(p, base + 32),
                f32_at(p, base + 36),
                f32_at(p, base + 40),
                f32_at(p, base + 44),
            ],
        })
    }

    fn lower_bound_glyph_start(
        &self,
        mut lower: usize,
        mut upper: usize,
        target: f64,
    ) -> Result<usize, RasterError> {
        if lower > upper || upper > self.glyph_count {
            return Err(RasterError::GlyphOutOfRange);
        }
        while lower < upper {
            let middle = lower + (upper - lower) / 2;
            if self.glyph_start_bp(middle)? < target {
                lower = middle + 1;
            } else {
                upper = middle;
            }
        }
        Ok(lower)
    }
}

pub struct Target<'a> {
    pub pixels: &'a mut [u8],
    pub roles: Option<&'a [u8]>,
    pub accumulator: Option<&'a mut [f64]>,
    role: usize,
}

impl<'a> Target<'a> {
    pub fn rgba(pixels: &'a mut [u8]) -> Self {
        Target {
            pixels,
            roles: None,
            accumulator: None,
            role: 0,
        }
    }

    pub fn role_weights(pixels: &'a mut [u8], roles: &'a [u8], accumulator: &'a mut [f64]) -> Self {
        Target {
            pixels,
            roles: Some(roles),
            accumulator: Some(accumulator),
            role: 0,
        }
    }

    fn blend(&mut self, offset: usize, color: &[f64; 3], alpha: f64) -> bool {
        match self.accumulator.as_deref_mut() {
            Some(accumulator) => role_over(accumulator, offset, self.role, alpha),
            None => source_over(self.pixels, offset, color, alpha),
        }
    }
}

pub fn rasterize_cell(
    sections: &Sections,
    partitions: &[Partition],
    cell: &Cell,
    surface: &Surface,
    target: &mut Target,
) -> Result<(u32, bool), RasterError> {
    let required_bytes = surface
        .width_px
        .checked_mul(surface.height_px)
        .and_then(|pixels| pixels.checked_mul(RGBA))
        .ok_or(RasterError::InvalidBufferSize)?;
    if target.pixels.len() < required_bytes {
        return Err(RasterError::InvalidBufferSize);
    }
    if let Some(accumulator) = target.accumulator.as_deref() {
        if accumulator.len() < required_bytes {
            return Err(RasterError::InvalidBufferSize);
        }
    }
    let last_lane_exclusive = cell
        .first_lane_row
        .checked_add(cell.source_lane_row_count)
        .ok_or(RasterError::PrefixOutOfRange)?;
    let scale_x = surface.tile_physical_width_px / cell.tile_span_bp;
    let guard_bp = surface.guard_px / scale_x;
    let sample_start_bp = cell.nominal_start_bp - guard_bp;
    let sample_end_bp = cell.nominal_end_bp_exclusive + guard_bp;
    let mut rasterized: u32 = 0;
    let mut wrote_pixel = false;
    for partition in partitions {
        if partition.max_end_bp <= sample_start_bp || partition.min_start_bp >= sample_end_bp {
            continue;
        }
        for lane in cell.first_lane_row..last_lane_exclusive {
            if lane + 1 >= partition.lane_prefix_count {
                continue;
            }
            let prefix_start = partition
                .lane_prefix_offset
                .checked_add(lane)
                .ok_or(RasterError::PrefixOutOfRange)?;
            let prefix_end = prefix_start
                .checked_add(1)
                .ok_or(RasterError::PrefixOutOfRange)?;
            let first = sections.prefix(prefix_start)?;
            let end = sections.prefix(prefix_end)?;
            let lane_first_record = partition
                .first_instance
                .checked_add(first)
                .ok_or(RasterError::GlyphOutOfRange)?;
            let lane_end_record = partition
                .first_instance
                .checked_add(end)
                .ok_or(RasterError::GlyphOutOfRange)?;
            if lane_first_record > lane_end_record || lane_end_record > sections.glyph_count {
                return Err(RasterError::GlyphOutOfRange);
            }
            let first_candidate = sections.lower_bound_glyph_start(
                lane_first_record,
                lane_end_record,
                sample_start_bp - sections.max_primitive_span_bp,
            )?;
            let end_candidate = sections.lower_bound_glyph_start(
                first_candidate,
                lane_end_record,
                sample_end_bp,
            )?;
            for record in first_candidate..end_candidate {
                let glyph = sections.glyph(record)?;
                if glyph.end_bp <= sample_start_bp || glyph.start_bp >= sample_end_bp {
                    continue;
                }
                if rasterized == 0 {
                    match target.accumulator.as_deref_mut() {
                        Some(accumulator) => accumulator.fill(0.0),
                        None => target.pixels.fill(0),
                    }
                }
                if let Some(roles) = target.roles {
                    let role = roles
                        .get(record)
                        .copied()
                        .ok_or(RasterError::GlyphOutOfRange)?
                        as usize;
                    if role >= RGBA {
                        return Err(RasterError::RoleOutOfRange);
                    }
                    target.role = role;
                }
                let local_lane = (lane - cell.first_lane_row) as f64;
                wrote_pixel = rasterize_glyph(cell, surface, target, &glyph, local_lane, scale_x)
                    || wrote_pixel;
                rasterized = rasterized
                    .checked_add(1)
                    .ok_or(RasterError::InvalidBufferSize)?;
            }
        }
    }
    if rasterized > 0 {
        if let Some(accumulator) = target.accumulator.as_deref() {
            for (byte, weight) in target.pixels.iter_mut().zip(accumulator) {
                *byte = js_round(js_min(1.0, *weight) * 255.0) as u8;
            }
        }
    }
    Ok((rasterized, wrote_pixel))
}

fn retained_subpixel_alpha_scale(actual_width_px: f64) -> f64 {
    if !actual_width_px.is_finite() || actual_width_px <= 0.0 {
        return 0.0;
    }
    let min_width = js_max(0.0, SUBPIXEL_MIN_WIDTH_PX);
    if actual_width_px >= min_width {
        return 1.0;
    }
    let support_width = js_max(js_max(actual_width_px, min_width), 1e-6);
    let coverage = js_max(0.0, js_min(1.0, actual_width_px / support_width));
    let gamma = js_max(0.01, SUBPIXEL_ALPHA_GAMMA);
    let min_alpha = js_max(0.0, js_min(1.0, SUBPIXEL_MIN_ALPHA_SCALE));
    js_min(1.0, js_max(min_alpha, pow(coverage, gamma)))
}

fn rasterize_glyph(
    cell: &Cell,
    surface: &Surface,
    target: &mut Target,
    glyph: &Glyph,
    local_lane: f64,
    scale_x: f64,
) -> bool {
    let dpr = surface.dpr;
    let mut x1 = surface.guard_px + (glyph.start_bp - cell.nominal_start_bp) * scale_x;
    let mut x2 = surface.guard_px + (glyph.end_bp - cell.nominal_start_bp) * scale_x;
    let actual_width_physical = js_max(0.0, x2 - x1);
    if actual_width_physical <= 0.0 {
        return false;
    }
    let stable_width_physical = js_max(actual_width_physical, dpr);
    if stable_width_physical > actual_width_physical {
        let middle = (x1 + x2) / 2.0;
        x1 = middle - stable_width_physical / 2.0;
        x2 = middle + stable_width_physical / 2.0;
    }
    let content_height = surface.lane_row_stride_px - surface.lane_row_tail_gutter_px;
    let center_y = local_lane * surface.lane_row_stride_px + content_height / 2.0;
    let half_h = glyph.half_h * dpr;
    let y1 = center_y - half_h;
    let y2 = center_y + half_h;
    let actual_width_css = actual_width_physical / dpr;
    let alpha = glyph.color[3] * retained_subpixel_alpha_scale(actual_width_css);
    if alpha <= 0.0 {
        return false;
    }
    let mut arrow_width = 0.0;
    if glyph.dir_sign != 0.0 {
        let candidate = js_min(
            js_min(
                2.0 * glyph.half_h * ARROW_HEIGHT_RATIO,
                actual_width_css * 0.3,
            ),
            ARROW_MAX_WIDTH_CSS_PX,
        );
        if actual_width_css > candidate * 2.0 {
            arrow_width = candidate * dpr;
        }
    }
    let color = [
        clamp01(glyph.color[0]),
        clamp01(glyph.color[1]),
        clamp01(glyph.color[2]),
    ];
    let (width, height) = (surface.width_px, surface.height_px);
    if arrow_width == 0.0 {
        return rasterize_rectangle(target, width, height, x1, y1, x2, y2, &color, alpha);
    }
    rasterize_arrow(
        target,
        width,
        height,
        x1,
        y1,
        x2,
        y2,
        center_y,
        arrow_width,
        glyph.dir_sign,
        &color,
        alpha,
    )
}

fn pixel_span(lo: f64, hi: f64, limit: usize) -> Option<(usize, usize)> {
    let min = js_max(0.0, lo.floor());
    let max = js_min(limit as f64 - 1.0, hi.ceil() - 1.0);
    if max < min {
        None
    } else {
        Some((min as usize, max as usize))
    }
}

#[allow(clippy::too_many_arguments)]
fn rasterize_rectangle(
    target: &mut Target,
    width: usize,
    height: usize,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    color: &[f64; 3],
    alpha: f64,
) -> bool {
    let (Some((min_x, max_x)), Some((min_y, max_y))) =
        (pixel_span(x1, x2, width), pixel_span(y1, y2, height))
    else {
        return false;
    };
    let mut wrote = false;
    for y in min_y..=max_y {
        let yf = y as f64;
        let coverage_y = js_max(0.0, js_min(yf + 1.0, y2) - js_max(yf, y1));
        if coverage_y == 0.0 {
            continue;
        }
        for x in min_x..=max_x {
            let xf = x as f64;
            let coverage_x = js_max(0.0, js_min(xf + 1.0, x2) - js_max(xf, x1));
            if coverage_x == 0.0 {
                continue;
            }
            wrote = target.blend(
                (y * width + x) * RGBA,
                color,
                alpha * coverage_x * coverage_y,
            ) || wrote;
        }
    }
    wrote
}

#[allow(clippy::too_many_arguments)]
fn rasterize_arrow(
    target: &mut Target,
    width: usize,
    height: usize,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    center_y: f64,
    arrow_width: f64,
    direction: f64,
    color: &[f64; 3],
    alpha: f64,
) -> bool {
    let (Some((min_x, max_x)), Some((min_y, max_y))) =
        (pixel_span(x1, x2, width), pixel_span(y1, y2, height))
    else {
        return false;
    };
    let mut wrote = false;
    for y in min_y..=max_y {
        for x in min_x..=max_x {
            let (xf, yf) = (x as f64, y as f64);
            let coverage = arrow_pixel_coverage(
                x1,
                y1,
                x2,
                y2,
                center_y,
                arrow_width,
                direction,
                xf,
                yf,
                xf + 1.0,
                yf + 1.0,
            );
            if coverage <= 0.0 {
                continue;
            }
            wrote =
                target.blend((y * width + x) * RGBA, color, alpha * js_min(1.0, coverage)) || wrote;
        }
    }
    wrote
}

#[allow(clippy::too_many_arguments)]
fn arrow_pixel_coverage(
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    center_y: f64,
    arrow_width: f64,
    direction: f64,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> f64 {
    let clipped_top = js_max(top, y1);
    let clipped_bottom = js_min(bottom, y2);
    if clipped_bottom <= clipped_top {
        return 0.0;
    }
    let clipped_left = js_max(left, x1);
    let clipped_right = js_min(right, x2);
    let width = clipped_right - clipped_left;
    if width <= 0.0 {
        return 0.0;
    }
    let base_x = if direction < 0.0 {
        x1 + arrow_width
    } else {
        x2 - arrow_width
    };
    let mut area = 0.0;
    let upper_bottom = js_min(clipped_bottom, center_y);
    if upper_bottom > clipped_top {
        let edge = |at: f64| {
            if direction < 0.0 {
                base_x - (arrow_width * (at - y1)) / (center_y - y1)
            } else {
                base_x + (arrow_width * (at - y1)) / (center_y - y1)
            }
        };
        let (edge_at_top, edge_at_bottom) = (edge(clipped_top), edge(upper_bottom));
        area += if direction < 0.0 {
            integrate_clamped_linear(
                clipped_right - edge_at_top,
                clipped_right - edge_at_bottom,
                upper_bottom - clipped_top,
                width,
            )
        } else {
            integrate_clamped_linear(
                edge_at_top - clipped_left,
                edge_at_bottom - clipped_left,
                upper_bottom - clipped_top,
                width,
            )
        };
    }
    let lower_top = js_max(clipped_top, center_y);
    if clipped_bottom > lower_top {
        let edge = |at: f64| {
            if direction < 0.0 {
                base_x - (arrow_width * (y2 - at)) / (y2 - center_y)
            } else {
                base_x + (arrow_width * (y2 - at)) / (y2 - center_y)
            }
        };
        let (edge_at_top, edge_at_bottom) = (edge(lower_top), edge(clipped_bottom));
        area += if direction < 0.0 {
            integrate_clamped_linear(
                clipped_right - edge_at_top,
                clipped_right - edge_at_bottom,
                clipped_bottom - lower_top,
                width,
            )
        } else {
            integrate_clamped_linear(
                edge_at_top - clipped_left,
                edge_at_bottom - clipped_left,
                clipped_bottom - lower_top,
                width,
            )
        };
    }
    area
}

fn integrate_clamped_linear(start_value: f64, end_value: f64, span: f64, maximum: f64) -> f64 {
    if start_value == end_value {
        return js_max(0.0, js_min(maximum, start_value)) * span;
    }
    let slope = (end_value - start_value) / span;
    (clamped_linear_antiderivative(end_value, maximum)
        - clamped_linear_antiderivative(start_value, maximum))
        / slope
}

fn clamped_linear_antiderivative(value: f64, maximum: f64) -> f64 {
    if value <= 0.0 {
        return 0.0;
    }
    if value >= maximum {
        return maximum * value - (maximum * maximum) / 2.0;
    }
    (value * value) / 2.0
}

fn rounded_scale(value: u8, factor: u32) -> u32 {
    (2 * value as u32 * factor + 255) / 510
}

fn source_over(pixels: &mut [u8], offset: usize, color: &[f64; 3], alpha: f64) -> bool {
    let source_alpha = js_round(clamp01(alpha) * 255.0);
    if source_alpha == 0.0 {
        return false;
    }
    let sa = source_alpha as u32;
    let inverse = 255 - sa;
    if offset.checked_add(RGBA).is_none_or(|end| end > pixels.len()) {
        return false;
    }
    let pixel: &mut [u8; 4] = (&mut pixels[offset..offset + RGBA])
        .try_into()
        .expect("pixel");
    for channel in 0..3 {
        let value =
            js_round(color[channel] * source_alpha) as u32 + rounded_scale(pixel[channel], inverse);
        pixel[channel] = value.min(255) as u8;
    }
    pixel[3] = (sa + rounded_scale(pixel[3], inverse)).min(255) as u8;
    true
}

fn role_over(accumulator: &mut [f64], offset: usize, role: usize, alpha: f64) -> bool {
    if role >= RGBA || offset.checked_add(RGBA).is_none_or(|end| end > accumulator.len()) {
        return false;
    }
    if js_round(clamp01(alpha) * 255.0) == 0.0 {
        return false;
    }
    let coverage = clamp01(alpha);
    let keep = 1.0 - coverage;
    for channel in 0..RGBA {
        accumulator[offset + channel] *= keep;
    }
    accumulator[offset + role] += coverage;
    true
}


#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;

    #[no_mangle]
    pub extern "C" fn broad_raster_alloc(len: usize) -> *mut u8 {
        let mut buffer = vec![0u64; len.div_ceil(8).max(1)].into_boxed_slice();
        let pointer = buffer.as_mut_ptr().cast::<u8>();
        std::mem::forget(buffer);
        pointer
    }

    #[no_mangle]
    pub extern "C" fn broad_raster_free(pointer: *mut u8, len: usize) {
        let words = len.div_ceil(8).max(1);
        unsafe {
            drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
                pointer.cast::<u64>(),
                words,
            )));
        }
    }

    static mut LAST_WROTE: u32 = 0;

    #[no_mangle]
    pub extern "C" fn broad_raster_last_wrote() -> u32 {
        unsafe { LAST_WROTE }
    }

    #[no_mangle]
    #[allow(clippy::too_many_arguments)]
    pub extern "C" fn broad_raster_cell(
        payload: *const u8,
        payload_len: usize,
        glyph_offset: usize,
        glyph_count: usize,
        prefix_offset: usize,
        prefix_count: usize,
        max_primitive_span_bp: f64,
        partitions: *const f64,
        partition_count: usize,
        tile_span_bp: f64,
        nominal_start_bp: f64,
        nominal_end_bp_exclusive: f64,
        first_lane_row: usize,
        source_lane_row_count: usize,
        tile_physical_width_px: f64,
        guard_px: f64,
        dpr: f64,
        lane_row_stride_px: f64,
        lane_row_tail_gutter_px: f64,
        width_px: usize,
        height_px: usize,
        pixels: *mut u8,
    ) -> i32 {
        cell_into(
            payload,
            payload_len,
            glyph_offset,
            glyph_count,
            prefix_offset,
            prefix_count,
            max_primitive_span_bp,
            partitions,
            partition_count,
            tile_span_bp,
            nominal_start_bp,
            nominal_end_bp_exclusive,
            first_lane_row,
            source_lane_row_count,
            tile_physical_width_px,
            guard_px,
            dpr,
            lane_row_stride_px,
            lane_row_tail_gutter_px,
            width_px,
            height_px,
            pixels,
            None,
        )
    }

    #[no_mangle]
    #[allow(clippy::too_many_arguments)]
    pub extern "C" fn broad_raster_cell_roles(
        payload: *const u8,
        payload_len: usize,
        glyph_offset: usize,
        glyph_count: usize,
        prefix_offset: usize,
        prefix_count: usize,
        max_primitive_span_bp: f64,
        partitions: *const f64,
        partition_count: usize,
        tile_span_bp: f64,
        nominal_start_bp: f64,
        nominal_end_bp_exclusive: f64,
        first_lane_row: usize,
        source_lane_row_count: usize,
        tile_physical_width_px: f64,
        guard_px: f64,
        dpr: f64,
        lane_row_stride_px: f64,
        lane_row_tail_gutter_px: f64,
        width_px: usize,
        height_px: usize,
        pixels: *mut u8,
        roles: *const u8,
        accumulator: *mut f64,
    ) -> i32 {
        let Some(pixel_bytes) = width_px
            .checked_mul(height_px)
            .and_then(|count| count.checked_mul(RGBA))
        else {
            return -4;
        };
        if (glyph_count > 0 && roles.is_null()) || (pixel_bytes > 0 && accumulator.is_null()) {
            return -4;
        }
        let role_weights = unsafe {
            (
                if glyph_count == 0 {
                    &[][..]
                } else {
                    std::slice::from_raw_parts(roles, glyph_count)
                },
                if pixel_bytes == 0 {
                    &mut [][..]
                } else {
                    std::slice::from_raw_parts_mut(accumulator, pixel_bytes)
                },
            )
        };
        cell_into(
            payload,
            payload_len,
            glyph_offset,
            glyph_count,
            prefix_offset,
            prefix_count,
            max_primitive_span_bp,
            partitions,
            partition_count,
            tile_span_bp,
            nominal_start_bp,
            nominal_end_bp_exclusive,
            first_lane_row,
            source_lane_row_count,
            tile_physical_width_px,
            guard_px,
            dpr,
            lane_row_stride_px,
            lane_row_tail_gutter_px,
            width_px,
            height_px,
            pixels,
            Some(role_weights),
        )
    }

    fn f64_to_usize(value: f64) -> Option<usize> {
        if !value.is_finite() || value < 0.0 || value.fract() != 0.0 || value > usize::MAX as f64 {
            return None;
        }
        Some(value as usize)
    }

    #[allow(clippy::too_many_arguments)]
    fn cell_into(
        payload: *const u8,
        payload_len: usize,
        glyph_offset: usize,
        glyph_count: usize,
        prefix_offset: usize,
        prefix_count: usize,
        max_primitive_span_bp: f64,
        partitions: *const f64,
        partition_count: usize,
        tile_span_bp: f64,
        nominal_start_bp: f64,
        nominal_end_bp_exclusive: f64,
        first_lane_row: usize,
        source_lane_row_count: usize,
        tile_physical_width_px: f64,
        guard_px: f64,
        dpr: f64,
        lane_row_stride_px: f64,
        lane_row_tail_gutter_px: f64,
        width_px: usize,
        height_px: usize,
        pixels: *mut u8,
        role_weights: Option<(&[u8], &mut [f64])>,
    ) -> i32 {
        let Some(partition_floats) = partition_count.checked_mul(5) else {
            return -4;
        };
        let Some(pixel_bytes) = width_px
            .checked_mul(height_px)
            .and_then(|count| count.checked_mul(RGBA))
        else {
            return -4;
        };
        if (payload_len > 0 && payload.is_null())
            || (partition_floats > 0 && partitions.is_null())
            || (pixel_bytes > 0 && pixels.is_null())
        {
            return -4;
        }
        let (payload, partition_values, pixels) = unsafe {
            (
                if payload_len == 0 {
                    &[][..]
                } else {
                    std::slice::from_raw_parts(payload, payload_len)
                },
                if partition_floats == 0 {
                    &[][..]
                } else {
                    std::slice::from_raw_parts(partitions, partition_floats)
                },
                if pixel_bytes == 0 {
                    &mut [][..]
                } else {
                    std::slice::from_raw_parts_mut(pixels, pixel_bytes)
                },
            )
        };
        let mut parsed_partitions = Vec::with_capacity(partition_count);
        for values in partition_values.chunks_exact(5) {
            let (Some(first_instance), Some(lane_prefix_offset), Some(lane_prefix_count)) = (
                f64_to_usize(values[0]),
                f64_to_usize(values[3]),
                f64_to_usize(values[4]),
            ) else {
                return -4;
            };
            parsed_partitions.push(Partition {
                first_instance,
                min_start_bp: values[1],
                max_end_bp: values[2],
                lane_prefix_offset,
                lane_prefix_count,
            });
        }
        let sections = Sections {
            payload,
            glyph_offset,
            glyph_count,
            prefix_offset,
            prefix_count,
            max_primitive_span_bp,
        };
        let cell = Cell {
            tile_span_bp,
            nominal_start_bp,
            nominal_end_bp_exclusive,
            first_lane_row,
            source_lane_row_count,
        };
        let surface = Surface {
            tile_physical_width_px,
            guard_px,
            dpr,
            lane_row_stride_px,
            lane_row_tail_gutter_px,
            width_px,
            height_px,
        };
        let mut target = match role_weights {
            Some((roles, accumulator)) => Target::role_weights(pixels, roles, accumulator),
            None => Target::rgba(pixels),
        };
        match rasterize_cell(&sections, &parsed_partitions, &cell, &surface, &mut target) {
            Ok((count, wrote)) => match i32::try_from(count) {
                Ok(count) => {
                    unsafe { LAST_WROTE = u32::from(wrote) };
                    count
                }
                Err(_) => -4,
            },
            Err(RasterError::PrefixOutOfRange) => -1,
            Err(RasterError::GlyphOutOfRange) => -2,
            Err(RasterError::RoleOutOfRange) => -3,
            Err(RasterError::InvalidBufferSize) => -4,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integer_blend_rounding_equals_javascript_for_every_byte_pair() {
        for value in 0..=255u8 {
            for factor in 0..=255u32 {
                let javascript = js_round((value as f64 * factor as f64) / 255.0) as u32;
                assert_eq!(
                    rounded_scale(value, factor),
                    javascript,
                    "{value} * {factor}"
                );
            }
        }
    }

    #[test]
    fn rounds_like_javascript_math_round() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(0.49999999999999994), 0.0);
        assert_eq!(js_round(254.5), 255.0);
        assert_eq!(js_round(0.0), 0.0);
    }

    #[test]
    fn min_and_max_keep_javascript_signed_zero_rules() {
        assert!(js_max(0.0, -0.0).is_sign_positive());
        assert!(js_max(-0.0, 0.0).is_sign_positive());
        assert!(js_min(0.0, -0.0).is_sign_negative());
        assert!(js_min(-0.0, 0.0).is_sign_negative());
        assert_eq!(js_max(1.0, 2.0), 2.0);
        assert_eq!(js_min(1.0, 2.0), 1.0);
    }

    fn encode_glyph(start_bp: f32, end_bp: f32, half_h: f32, color: [f32; 4]) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(GLYPH_STRIDE_BYTES);
        for v in [
            0.0f32, start_bp, 0.0f32, end_bp, 0.0f32, half_h, 0.0f32, 0.0f32, color[0], color[1],
            color[2], color[3],
        ] {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        bytes
    }

    fn test_surface() -> Surface {
        Surface {
            tile_physical_width_px: 8.0,
            guard_px: 0.0,
            dpr: 1.0,
            lane_row_stride_px: 8.0,
            lane_row_tail_gutter_px: 0.0,
            width_px: 8,
            height_px: 8,
        }
    }

    fn test_cell() -> Cell {
        Cell {
            tile_span_bp: 100.0,
            nominal_start_bp: 0.0,
            nominal_end_bp_exclusive: 100.0,
            first_lane_row: 0,
            source_lane_row_count: 1,
        }
    }

    #[test]
    fn truncated_prefix_payload_returns_error_instead_of_panicking() {
        let payload = vec![0u8; 2];
        let sections = Sections {
            payload: &payload,
            glyph_offset: 0,
            glyph_count: 0,
            prefix_offset: 0,
            prefix_count: 2,
            max_primitive_span_bp: 10.0,
        };
        let partitions = [Partition {
            first_instance: 0,
            min_start_bp: 0.0,
            max_end_bp: 100.0,
            lane_prefix_offset: 0,
            lane_prefix_count: 2,
        }];
        let mut pixels = vec![0u8; 8 * 8 * RGBA];
        let mut target = Target::rgba(&mut pixels);
        let result = rasterize_cell(
            &sections,
            &partitions,
            &test_cell(),
            &test_surface(),
            &mut target,
        );
        assert_eq!(result, Err(RasterError::PrefixOutOfRange));
    }

    #[test]
    fn out_of_range_or_inverted_lane_prefix_returns_error_before_binary_search() {
        let mut payload = encode_glyph(10.0, 50.0, 4.0, [1.0, 0.0, 0.0, 1.0]);
        let prefix_offset = payload.len();
        payload.extend_from_slice(&0u32.to_le_bytes());
        payload.extend_from_slice(&5u32.to_le_bytes());
        let sections = Sections {
            payload: &payload,
            glyph_offset: 0,
            glyph_count: 1,
            prefix_offset,
            prefix_count: 2,
            max_primitive_span_bp: 50.0,
        };
        let partitions = [Partition {
            first_instance: 0,
            min_start_bp: 0.0,
            max_end_bp: 100.0,
            lane_prefix_offset: 0,
            lane_prefix_count: 2,
        }];
        let mut pixels = vec![0u8; 8 * 8 * RGBA];
        let mut target = Target::rgba(&mut pixels);
        let result = rasterize_cell(
            &sections,
            &partitions,
            &test_cell(),
            &test_surface(),
            &mut target,
        );
        assert_eq!(result, Err(RasterError::GlyphOutOfRange));
    }

    #[test]
    fn out_of_range_role_index_returns_error_instead_of_corrupting_accumulator() {
        let mut payload = encode_glyph(10.0, 90.0, 4.0, [1.0, 0.0, 0.0, 1.0]);
        let prefix_offset = payload.len();
        payload.extend_from_slice(&0u32.to_le_bytes());
        payload.extend_from_slice(&1u32.to_le_bytes());
        let sections = Sections {
            payload: &payload,
            glyph_offset: 0,
            glyph_count: 1,
            prefix_offset,
            prefix_count: 2,
            max_primitive_span_bp: 80.0,
        };
        let partitions = [Partition {
            first_instance: 0,
            min_start_bp: 0.0,
            max_end_bp: 100.0,
            lane_prefix_offset: 0,
            lane_prefix_count: 2,
        }];
        let mut pixels = vec![0u8; 8 * 8 * RGBA];
        let roles = [9u8];
        let mut accumulator = vec![0.0f64; 8 * 8 * RGBA];
        let mut target = Target::role_weights(&mut pixels, &roles, &mut accumulator);
        let result = rasterize_cell(
            &sections,
            &partitions,
            &test_cell(),
            &test_surface(),
            &mut target,
        );
        assert_eq!(result, Err(RasterError::RoleOutOfRange));
    }

    #[test]
    fn inverted_lane_prefix_and_undersized_pixel_buffer_return_errors() {
        let mut payload = encode_glyph(10.0, 50.0, 4.0, [1.0, 0.0, 0.0, 1.0]);
        let prefix_offset = payload.len();
        payload.extend_from_slice(&1u32.to_le_bytes());
        payload.extend_from_slice(&0u32.to_le_bytes());
        let sections = Sections {
            payload: &payload,
            glyph_offset: 0,
            glyph_count: 1,
            prefix_offset,
            prefix_count: 2,
            max_primitive_span_bp: 50.0,
        };
        let partitions = [Partition {
            first_instance: 0,
            min_start_bp: 0.0,
            max_end_bp: 100.0,
            lane_prefix_offset: 0,
            lane_prefix_count: 2,
        }];
        let mut pixels = vec![0u8; 8 * 8 * RGBA];
        let mut target = Target::rgba(&mut pixels);
        assert_eq!(
            rasterize_cell(
                &sections,
                &partitions,
                &test_cell(),
                &test_surface(),
                &mut target,
            ),
            Err(RasterError::GlyphOutOfRange)
        );

        let mut short_pixels = vec![0u8; 16];
        let mut short_target = Target::rgba(&mut short_pixels);
        assert_eq!(
            rasterize_cell(
                &sections,
                &partitions,
                &test_cell(),
                &test_surface(),
                &mut short_target,
            ),
            Err(RasterError::InvalidBufferSize)
        );
    }

    mod proptests {
        use super::*;
        use proptest::prelude::*;

        fn encode_glyph_with_dir(
            start_bp: f64,
            end_bp: f64,
            half_h: f32,
            dir_sign: f32,
            color: [f32; 4],
        ) -> Vec<u8> {
            let start_chunk = (start_bp / BP_COORDINATE_CHUNK_SIZE).floor();
            let start_rem = start_bp - start_chunk * BP_COORDINATE_CHUNK_SIZE;
            let end_chunk = (end_bp / BP_COORDINATE_CHUNK_SIZE).floor();
            let end_rem = end_bp - end_chunk * BP_COORDINATE_CHUNK_SIZE;
            let mut bytes = Vec::with_capacity(GLYPH_STRIDE_BYTES);
            for v in [
                start_chunk as f32,
                start_rem as f32,
                end_chunk as f32,
                end_rem as f32,
                0.0f32,
                half_h,
                dir_sign,
                0.0f32,
                color[0],
                color[1],
                color[2],
                color[3],
            ] {
                bytes.extend_from_slice(&v.to_le_bytes());
            }
            bytes
        }

        fn painted_x_bounds(pixels: &[u8], width: usize, height: usize) -> Option<(usize, usize)> {
            let mut min_x = usize::MAX;
            let mut max_x = 0usize;
            let mut found = false;
            for y in 0..height {
                for x in 0..width {
                    if pixels[(y * width + x) * RGBA + 3] > 0 {
                        min_x = min_x.min(x);
                        max_x = max_x.max(x);
                        found = true;
                    }
                }
            }
            found.then_some((min_x, max_x))
        }

        fn painted_y_bounds(pixels: &[u8], width: usize, height: usize) -> Option<(usize, usize)> {
            let mut min_y = usize::MAX;
            let mut max_y = 0usize;
            let mut found = false;
            for y in 0..height {
                for x in 0..width {
                    if pixels[(y * width + x) * RGBA + 3] > 0 {
                        min_y = min_y.min(y);
                        max_y = max_y.max(y);
                        found = true;
                    }
                }
            }
            found.then_some((min_y, max_y))
        }

        proptest! {
            #![proptest_config(ProptestConfig::with_cases(256))]

            #[test]
            fn pixel_span_stays_within_surface_bounds(
                lo in -1000.0f64..1000.0,
                hi in -1000.0f64..1000.0,
                limit in 0usize..=512,
            ) {
                match pixel_span(lo, hi, limit) {
                    Some((min, max)) => {
                        prop_assert!(limit > 0);
                        prop_assert!(min <= max);
                        prop_assert!(max < limit);
                    }
                    None => {
                        prop_assert!(
                            limit == 0
                                || hi.ceil() - 1.0 < 0.0
                                || lo.floor() >= limit as f64
                                || hi.ceil() - 1.0 < lo.floor()
                        );
                    }
                }
            }

            #[test]
            fn subpixel_alpha_scale_is_bounded_and_monotone(
                w1 in -10.0f64..10.0,
                delta in 0.0f64..10.0,
            ) {
                let w2 = w1 + delta;
                let a1 = retained_subpixel_alpha_scale(w1);
                let a2 = retained_subpixel_alpha_scale(w2);
                prop_assert!(a1.is_finite() && (0.0..=1.0).contains(&a1));
                prop_assert!(a2.is_finite() && (0.0..=1.0).contains(&a2));
                prop_assert!(a1 <= a2);
                if w1 <= 0.0 {
                    prop_assert_eq!(a1, 0.0);
                }
                if w2 >= SUBPIXEL_MIN_WIDTH_PX {
                    prop_assert_eq!(a2, 1.0);
                }
            }

            #[test]
            fn arrow_coverage_is_bounded_and_horizontally_symmetric(
                x1 in 0.0f64..20.0,
                width in 2.0f64..20.0,
                y1 in 0.0f64..20.0,
                height in 2.0f64..20.0,
                arrow_frac in 0.01f64..0.49,
                px in -2.0f64..42.0,
                py in -2.0f64..42.0,
            ) {
                let x2 = x1 + width;
                let y2 = y1 + height;
                let center_y = (y1 + y2) / 2.0;
                let arrow_width = width * arrow_frac;

                let fwd = arrow_pixel_coverage(
                    x1, y1, x2, y2, center_y, arrow_width, 1.0, px, py, px + 1.0, py + 1.0,
                );
                let mirror_left = x1 + x2 - (px + 1.0);
                let mirror_right = x1 + x2 - px;
                let rev = arrow_pixel_coverage(
                    x1,
                    y1,
                    x2,
                    y2,
                    center_y,
                    arrow_width,
                    -1.0,
                    mirror_left,
                    py,
                    mirror_right,
                    py + 1.0,
                );
                prop_assert!(fwd.is_finite() && (-1e-9..=1.0 + 1e-9).contains(&fwd));
                prop_assert!(rev.is_finite() && (-1e-9..=1.0 + 1e-9).contains(&rev));
                prop_assert!((fwd - rev).abs() < 1e-9);
            }

            #[test]
            fn role_over_preserves_probability_simplex_bounds(
                blends in prop::collection::vec((0usize..4, 0.0f64..=1.0), 1..=16)
            ) {
                let mut acc = [0.0f64; 4];
                for (role, alpha) in blends {
                    let _ = role_over(&mut acc, 0, role, alpha);
                    let sum: f64 = acc.iter().sum();
                    for &w in &acc {
                        prop_assert!(w.is_finite() && (-1e-12..=1.0 + 1e-12).contains(&w));
                    }
                    prop_assert!(sum <= 1.0 + 1e-12);
                }
            }

            #[test]
            fn horizontal_and_vertical_projection_is_monotonic(
                start_a in 10.0f64..100.0,
                shift_bp in 0.0f64..100.0,
                span_bp in 10.0f64..60.0,
                dir_sign in prop_oneof![Just(-1.0f32), Just(0.0f32), Just(1.0f32)],
            ) {
                let surface = Surface {
                    tile_physical_width_px: 64.0,
                    guard_px: 4.0,
                    dpr: 1.0,
                    lane_row_stride_px: 12.0,
                    lane_row_tail_gutter_px: 2.0,
                    width_px: 72,
                    height_px: 36,
                };
                let cell = Cell {
                    tile_span_bp: 300.0,
                    nominal_start_bp: 0.0,
                    nominal_end_bp_exclusive: 300.0,
                    first_lane_row: 0,
                    source_lane_row_count: 3,
                };
                let render_single = |lane: usize, s: f64, e: f64| -> Result<Vec<u8>, TestCaseError> {
                    let mut payload =
                        encode_glyph_with_dir(s, e, 3.0, dir_sign, [0.8, 0.2, 0.4, 1.0]);
                    let prefix_offset = payload.len();
                    let prefixes: [u32; 4] = [
                        0,
                        u32::from(lane == 0),
                        u32::from(lane <= 1),
                        1,
                    ];
                    for p in prefixes {
                        payload.extend_from_slice(&p.to_le_bytes());
                    }
                    let sections = Sections {
                        payload: &payload,
                        glyph_offset: 0,
                        glyph_count: 1,
                        prefix_offset,
                        prefix_count: 4,
                        max_primitive_span_bp: (e - s).max(1.0),
                    };
                    let partitions = [Partition {
                        first_instance: 0,
                        min_start_bp: s,
                        max_end_bp: e,
                        lane_prefix_offset: 0,
                        lane_prefix_count: 4,
                    }];
                    let mut pixels = vec![0u8; surface.width_px * surface.height_px * RGBA];
                    let mut target = Target::rgba(&mut pixels);
                    let (count, wrote) =
                        rasterize_cell(&sections, &partitions, &cell, &surface, &mut target)
                            .unwrap();
                    prop_assert_eq!(count, 1);
                    prop_assert!(wrote);
                    Ok(pixels)
                };

                let start_b = start_a + shift_bp;
                let pix_a = render_single(0, start_a, start_a + span_bp)?;
                let pix_b = render_single(0, start_b, start_b + span_bp)?;
                let (min_xa, max_xa) = painted_x_bounds(&pix_a, surface.width_px, surface.height_px).unwrap();
                let (min_xb, max_xb) = painted_x_bounds(&pix_b, surface.width_px, surface.height_px).unwrap();
                prop_assert!(min_xa <= min_xb);
                prop_assert!(max_xa <= max_xb);

                let pix_lane2 = render_single(2, start_a, start_a + span_bp)?;
                let (_, max_y0) = painted_y_bounds(&pix_a, surface.width_px, surface.height_px).unwrap();
                let (min_y2, _) = painted_y_bounds(&pix_lane2, surface.width_px, surface.height_px).unwrap();
                prop_assert!(max_y0 < min_y2);
            }

            #[test]
            fn arbitrary_payloads_and_dimensions_never_panic(
                payload in prop::collection::vec(any::<u8>(), 0..=256),
                glyph_offset in 0usize..=300,
                glyph_count in 0usize..=8,
                prefix_offset in 0usize..=300,
                prefix_count in 0usize..=8,
                width_px in 0usize..=16,
                height_px in 0usize..=16,
                first_lane_row in 0usize..=4,
                source_lane_row_count in 0usize..=4,
                pixel_buf_len in 0usize..=1024,
                use_roles in any::<bool>(),
                roles in prop::collection::vec(0u8..=8, 0..=8),
            ) {
                let sections = Sections {
                    payload: &payload,
                    glyph_offset,
                    glyph_count,
                    prefix_offset,
                    prefix_count,
                    max_primitive_span_bp: 100.0,
                };
                let partitions = [Partition {
                    first_instance: 0,
                    min_start_bp: -1000.0,
                    max_end_bp: 1000.0,
                    lane_prefix_offset: 0,
                    lane_prefix_count: prefix_count,
                }];
                let cell = Cell {
                    tile_span_bp: 100.0,
                    nominal_start_bp: 0.0,
                    nominal_end_bp_exclusive: 100.0,
                    first_lane_row,
                    source_lane_row_count,
                };
                let surface = Surface {
                    tile_physical_width_px: width_px.max(1) as f64,
                    guard_px: 0.0,
                    dpr: 1.0,
                    lane_row_stride_px: 4.0,
                    lane_row_tail_gutter_px: 0.0,
                    width_px,
                    height_px,
                };
                let mut pixels = vec![0u8; pixel_buf_len];
                let mut accumulator = vec![0.0f64; pixel_buf_len];
                let mut target = if use_roles {
                    Target::role_weights(&mut pixels, &roles, &mut accumulator)
                } else {
                    Target::rgba(&mut pixels)
                };
                let _ = rasterize_cell(&sections, &partitions, &cell, &surface, &mut target);
            }
        }
    }
}
