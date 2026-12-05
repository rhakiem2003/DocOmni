const { createCanvas, loadImage } = require('@napi-rs/canvas');

function groupRuns(indices, maxGap = 1) {
  const groups = [];
  for (const value of indices) {
    const last = groups[groups.length - 1];
    if (last && value - last[last.length - 1] <= maxGap + 1) last.push(value);
    else groups.push([value]);
  }
  return groups;
}

function collapseNearbyVerticalCandidates(candidates, tolerancePoints = 5.5) {
  const sorted = candidates.slice().sort((a, b) => a.xPoints - b.xPoints);
  const groups = [];
  for (const candidate of sorted) {
    const last = groups[groups.length - 1];
    if (last && candidate.xPoints - last[last.length - 1].xPoints <= tolerancePoints) {
      last.push(candidate);
    } else {
      groups.push([candidate]);
    }
  }
  return groups.map(group => group.reduce((best, current) =>
    current.coverage > best.coverage ? current : best
  ));
}

/**
 * Recover thin table rules from the locally rendered PDF page.
 * The page image is used only as a line detector input. It is never embedded
 * into the generated DOCX.
 */
async function detectRasterTableLines(imageBuffer, page, options = {}) {
  if (!Buffer.isBuffer(imageBuffer) || !imageBuffer.length) {
    return { lines: [], diagnostic: { reason: 'missing-rendered-page' } };
  }
  const pageWidth = Number(page?.widthPoints);
  const pageHeight = Number(page?.heightPoints);
  if (!(pageWidth > 0 && pageHeight > 0)) {
    return { lines: [], diagnostic: { reason: 'invalid-page-dimensions' } };
  }

  const image = await loadImage(imageBuffer);
  const width = image.width;
  const height = image.height;
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, width, height).data;
  const dark = new Uint8Array(width * height);
  const threshold = Math.max(120, Math.min(220, Number(options.inkThreshold) || 175));
  const left = Math.floor(width * 0.025);
  const right = Math.ceil(width * 0.975);

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    const darkOffset = y * width;
    for (let x = left; x < right; x++) {
      const offset = rowOffset + x * 4;
      const luminance = (
        pixels[offset] * 299 +
        pixels[offset + 1] * 587 +
        pixels[offset + 2] * 114
      ) / 1000;
      dark[darkOffset + x] = luminance < threshold ? 1 : 0;
    }
  }

  // Photo/logo/signature pixels must not be mistaken for table rules.
  for (const image of options.imagePlacements || []) {
    const imageLeft = Math.max(left, Math.floor((Number(image.x) || 0) * width / pageWidth));
    const imageRight = Math.min(right, Math.ceil(((Number(image.x) || 0) + (Number(image.widthPoints) || 0)) * width / pageWidth));
    const imageTop = Math.max(0, Math.floor((pageHeight - (Number(image.y) || 0)) * height / pageHeight));
    const imageBottom = Math.min(height, Math.ceil((pageHeight - ((Number(image.y) || 0) - (Number(image.heightPoints) || 0))) * height / pageHeight));
    for (let y = imageTop; y < imageBottom; y++) dark.fill(0, y * width + imageLeft, y * width + imageRight);
  }

  const horizontalProjection = new Uint32Array(height);
  const horizontalMinimum = (right - left) * (Number(options.horizontalCoverage) || 0.65);
  for (let y = 0; y < height; y++) {
    let count = 0;
    const offset = y * width;
    for (let x = left; x < right; x++) count += dark[offset + x];
    horizontalProjection[y] = count;
  }
  const horizontalIndices = [];
  for (let y = 0; y < height; y++) {
    if (horizontalProjection[y] >= horizontalMinimum) horizontalIndices.push(y);
  }
  const horizontalGroups = groupRuns(horizontalIndices, 1).filter(group =>
    Math.max(...group.map(y => horizontalProjection[y])) >= (right - left) * 0.68
  );
  if (horizontalGroups.length < 4) {
    return { lines: [], diagnostic: { reason: 'insufficient-horizontal-rules', horizontalCount: horizontalGroups.length } };
  }

  const horizontal = horizontalGroups.map(group => ({
    pixel: group.reduce((sum, value) => sum + value, 0) / group.length,
    strength: Math.max(...group.map(y => horizontalProjection[y]))
  }));
  const tableTop = horizontal[0].pixel;
  const tableBottom = horizontal[horizontal.length - 1].pixel;
  const tableHeightPixels = Math.max(1, tableBottom - tableTop);
  const gaps = horizontal.slice(1).map((line, index) =>
    line.pixel - horizontal[index].pixel
  ).sort((a, b) => a - b);
  const medianGap = gaps[Math.floor(gaps.length / 2)] || 35;

  const verticalProjection = new Uint32Array(width);
  for (let x = left; x < right; x++) {
    let count = 0;
    for (let y = Math.ceil(tableTop); y <= Math.floor(tableBottom); y++) {
      count += dark[y * width + x];
    }
    verticalProjection[x] = count;
  }
  const verticalIndices = [];
  const verticalProjectionMinimum = tableHeightPixels * (
    Number(options.verticalProjectionCoverage) || 0.14
  );
  for (let x = left; x < right; x++) {
    if (verticalProjection[x] >= verticalProjectionMinimum) verticalIndices.push(x);
  }

  const verticalGroups = groupRuns(verticalIndices, 1);
  const scaleX = width / pageWidth;
  const scaleY = height / pageHeight;
  const minimumVerticalCoverage = tableHeightPixels * (
    Number(options.verticalLineCoverage) || 0.07
  );
  const candidates = [];
  for (const group of verticalGroups) {
    const pixelX = group.reduce((sum, value) => sum + value, 0) / group.length;
    const mask = [];
    for (let y = Math.ceil(tableTop); y <= Math.floor(tableBottom); y++) {
      let count = 0;
      for (let dx = -1; dx <= 1; dx++) {
        count += dark[y * width + Math.max(0, Math.min(width - 1, Math.round(pixelX) + dx))];
      }
      if (count >= 1) mask.push(y);
    }
    const runs = groupRuns(mask, 1).filter(run =>
      run.length >= Math.max(8, medianGap * 0.3)
    );
    const coverage = runs.reduce((sum, run) => sum + run.length, 0);
    if (coverage < Math.max(medianGap * 1.15, minimumVerticalCoverage)) continue;
    candidates.push({
      xPixels: pixelX,
      xPoints: pixelX / scaleX,
      coverage,
      runs
    });
  }

  const verticalCandidates = collapseNearbyVerticalCandidates(candidates);
  if (verticalCandidates.length < 3) {
    return {
      lines: [],
      diagnostic: {
        reason: 'insufficient-vertical-rules',
        horizontalCount: horizontal.length,
        verticalCandidates: verticalCandidates.length
      }
    };
  }

  const minX = Math.min(...verticalCandidates.map(candidate => candidate.xPoints));
  const maxX = Math.max(...verticalCandidates.map(candidate => candidate.xPoints));
  const lines = [];
  for (const candidate of verticalCandidates) {
    for (const run of candidate.runs) {
      lines.push({
        orientation: 'vertical',
        x: candidate.xPoints,
        y1: pageHeight - Math.min(height, run[run.length - 1] + 3) / scaleY,
        y2: pageHeight - Math.max(0, run[0] - 3) / scaleY
      });
    }
  }
  const minimumHorizontalSegmentPixels = Math.max(
    12,
    Number(options.minimumHorizontalSegmentPixels) || width * 0.45
  );
  for (const line of horizontal) {
    const yStart = Math.max(0, Math.floor(line.pixel - 2));
    const yEnd = Math.min(height - 1, Math.ceil(line.pixel + 2));
    const segmentPixels = [];
    for (let x = left; x < right; x++) {
      let ink = 0;
      for (let y = yStart; y <= yEnd; y++) ink += dark[y * width + x];
      if (ink >= 1) segmentPixels.push(x);
    }
    const segments = groupRuns(segmentPixels, 3).filter(segment =>
      segment[segment.length - 1] - segment[0] + 1 >= minimumHorizontalSegmentPixels
    );
    for (const segment of segments) {
      lines.push({
        orientation: 'horizontal',
        x1: segment[0] / scaleX,
        x2: (segment[segment.length - 1] + 1) / scaleX,
        y: pageHeight - line.pixel / scaleY
      });
    }
  }

  // Keep an unexpanded baseline so callers can prefer a complete grid when
  // partial text-like strokes would make the reconstructed grid less reliable.
  const baseLineCount = lines.length;

  // Recover internal row separators that do not span the full table width.
  // Accept a partial rule only when both endpoints align to known vertical
  // rules. This prevents ordinary text strokes from becoming table borders.
  const partialMinimumPixels = Math.max(
    16,
    Number(options.minimumPartialHorizontalSegmentPixels) || width * 0.035
  );
  const endpointTolerancePixels = Math.max(
    3,
    Number(options.partialEndpointTolerancePixels) || 7
  );
  const verticalAnchors = verticalCandidates
    .map(candidate => candidate.xPixels)
    .sort((a, b) => a - b);
  const nearestAnchor = value => {
    let best = null;
    for (let index = 0; index < verticalAnchors.length; index++) {
      const distance = Math.abs(verticalAnchors[index] - value);
      if (!best || distance < best.distance) best = { index, x: verticalAnchors[index], distance };
    }
    return best;
  };
  const partialYsByPair = new Map();
  const scanTop = Math.max(0, Math.floor(tableTop) + 1);
  const scanBottom = Math.min(height - 1, Math.ceil(tableBottom) - 1);
  for (let y = scanTop; y <= scanBottom; y++) {
    if (horizontal.some(rule => Math.abs(rule.pixel - y) <= 2.5)) continue;
    const rowInk = [];
    for (let x = left; x < right; x++) {
      let ink = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const sampleY = y + dy;
        if (sampleY >= 0 && sampleY < height && dark[sampleY * width + x]) {
          ink = 1;
          break;
        }
      }
      if (ink) rowInk.push(x);
    }
    const segments = groupRuns(rowInk, 3);
    for (const segment of segments) {
      const start = segment[0];
      const end = segment[segment.length - 1] + 1;
      const segmentLength = end - start;
      if (segmentLength < partialMinimumPixels) continue;
      let maxRowCoverage = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const sampleY = y + dy;
        if (sampleY < 0 || sampleY >= height) continue;
        let rowInkCount = 0;
        for (let x = start; x < end; x++) rowInkCount += dark[sampleY * width + x];
        maxRowCoverage = Math.max(maxRowCoverage, rowInkCount / segmentLength);
      }
      if (maxRowCoverage < (Number(options.minimumPartialHorizontalRowCoverage) || 0.55)) continue;
      const startAnchor = nearestAnchor(start);
      const endAnchor = nearestAnchor(end);
      if (!startAnchor || !endAnchor ||
          startAnchor.distance > endpointTolerancePixels ||
          endAnchor.distance > endpointTolerancePixels ||
          endAnchor.index <= startAnchor.index) continue;
      if (endAnchor.x - startAnchor.x < partialMinimumPixels) continue;
      const key = startAnchor.index + ':' + endAnchor.index;
      if (!partialYsByPair.has(key)) partialYsByPair.set(key, []);
      partialYsByPair.get(key).push(y);
    }
  }

  let partialRuleCount = 0;
  for (const [key, values] of partialYsByPair) {
    const ys = values.slice().sort((a, b) => a - b);
    const groups = [];
    for (const y of ys) {
      const last = groups[groups.length - 1];
      if (last && y - last[last.length - 1] <= 2) last.push(y);
      else groups.push([y]);
    }
    const [startIndex, endIndex] = key.split(':').map(Number);
    for (const group of groups) {
      const pixelY = group.reduce((sum, value) => sum + value, 0) / group.length;
      const yPoints = pageHeight - pixelY / scaleY;
      if (lines.some(line =>
        line.orientation === 'horizontal' &&
        Math.abs(line.y - yPoints) <= 1.5 &&
        Math.abs(line.x1 - verticalAnchors[startIndex] / scaleX) <= 1.5 &&
        Math.abs(line.x2 - verticalAnchors[endIndex] / scaleX) <= 1.5
      )) continue;
      lines.push({
        orientation: 'horizontal',
        x1: verticalAnchors[startIndex] / scaleX,
        x2: verticalAnchors[endIndex] / scaleX,
        y: yPoints
      });
      partialRuleCount++;
    }
  }

  return {
    lines,
    baseLines: lines.slice(0, baseLineCount),
    diagnostic: {
      horizontalRules: horizontal.length,
      partialHorizontalRules: partialRuleCount,
      verticalRules: verticalCandidates.map(candidate => ({
        x: Number(candidate.xPoints.toFixed(2)),
        coverageRatio: Number((candidate.coverage / tableHeightPixels).toFixed(3)),
        segments: candidate.runs.length
      })),
      lineCount: lines.length
    }
  };
}

module.exports = { detectRasterTableLines };
