'use strict';

// Local capture/encoder pressure only. Network congestion remains WebRTC's job.
// Samples arrive every two seconds. A failed probe must not cause repeated resizing.
class ScreenPerformance {
  constructor(q, mode) {
    this.base = { ...q };
    this.mode = mode;
    this.level = 0;
    this.bad = 0;
    this.good = 0;
    this.motion = mode !== 'text' && q.fps > 30;
    this.probe = null;
    this.hold = null;
    this.cooldown = 0;
    this.recentRecovery = 0;
    let sizes = mode === 'text'
      ? [[1, q.fps], [1, 30], [1, 20], [0.75, 15], [0.5, 15]]
      : [[1, q.fps], [0.75, 30], [0.5, 30]];
    if (this.motion) {
      // On software capture the source can already be 540p. Leave one spatial
      // step for WebRTC before dropping cadence under sustained encoder load.
      const heights = [q.h, ...[1080, 900, 720, 540, 360].filter(h => h < q.h)];
      const floor = heights.at(-1) / q.h;
      sizes = [...heights.map(h => [h / q.h, q.fps]), [floor, 45], [floor, 30]];
    }
    this.levels = sizes.map(([scale, fps]) => ({
      w: Math.round(q.w * scale / 2) * 2, h: Math.round(q.h * scale / 2) * 2,
      fps: Math.min(q.fps, fps), br: q.br,
    })).filter((quality, index, all) => !index || quality.w !== all[index - 1].w || quality.fps !== all[index - 1].fps);
  }
  quality(level = this.level) {
    // Hardware pressure is handled with capture pixels/FPS. Cutting the bitrate
    // ceiling as well caused a second spatial downgrade inside WebRTC (1.22.30).
    return { ...this.levels[level] };
  }
  sample({ reason, gpu, captureFps, fps, placeholder = false }) {
    if (placeholder) { this.bad = this.good = 0; return null; }
    const target = this.quality().fps;
    const gpuSlow = gpu >= 95 && Number.isFinite(captureFps) &&
      captureFps >= 5 && captureFps < target * (this.motion ? 0.82 : 0.7);
    if (this.hold && (!gpuSlow || reason === 'cpu' || this.level !== this.hold.level || captureFps < this.hold.fps * 0.8)) {
      this.hold = null;
    }
    const pressure = reason === 'cpu' || (gpuSlow && !this.hold);
    if (this.cooldown) this.cooldown--;
    if (!gpuSlow || reason === 'cpu') this.probe = null;
    const previous = this.quality(Math.max(0, this.level - 1));
    const canRestore = gpu == null || gpu < 90 || previous.fps === target;
    // A spatial reduction may be probed back at the same FPS even if the game
    // still occupies the GPU. Bandwidth is independently controlled by WebRTC.
    const healthy = !pressure && canRestore && captureFps >= target * 0.9 && fps >= target * 0.9;
    this.bad = pressure ? this.bad + 1 : 0;
    this.good = healthy ? this.good + 1 : 0;
    let level = this.level;
    if (this.bad >= 3 && level < this.levels.length - 1) {
      // Some games cap the source itself. If two smaller captures buy no
      // frames, undo the probes instead of permanently blurring the picture.
      if (this.motion && reason !== 'cpu' && target === this.base.fps) {
        this.probe ??= { level, fps: captureFps };
        const lastSize = this.levels[level + 1].fps < target;
        if (level > this.probe.level && (level - this.probe.level >= 2 || lastSize) && captureFps <= this.probe.fps + 2) {
          level = this.probe.level;
          this.hold = { level, fps: captureFps };
          this.probe = null;
        } else level++;
      } else level++;
      if (this.recentRecovery > 0) this.cooldown = 15;
    } else if (this.good >= (this.motion ? 6 : 15) && !this.cooldown && level > 0) {
      level--;
      this.recentRecovery = 6;
    }
    if (this.recentRecovery) this.recentRecovery--;
    if (level === this.level) return null;
    this.bad = this.good = 0;
    return { level, q: this.quality(level) };
  }
}
function screenDiagnostics(data) {
  const safe = {};
  for (const key of ['captureFps', 'targetFps', 'targetW', 'targetH', 'maxMbps', 'adaptLevel',
    'priorityRequested', 'priorityApplied', 'priorityFailed', 'priorityHigh', 'priorityAbove']) {
    if (Number.isFinite(data[key])) safe[key] = data[key];
  }
  for (const key of ['priorityPending', 'priorityUnavailable']) if (typeof data[key] === 'boolean') safe[key] = data[key];
  if (['cpu', 'bandwidth', 'none', 'other'].includes(data.rawReason)) safe.rawReason = data.rawReason;
  return safe;
}
if (typeof module === 'object') module.exports = { ScreenPerformance, screenDiagnostics };

// Android keeps one MediaProjection session. Change the encoder's output,
// never reopen the consent dialog when a viewer changes quality.
function phoneQuality(q, paced, sh) {
  const level = sh?.performance?.quality();
  const fps = level?.fps || q.fps;
  return { scale: level ? q.maxSide / level.w : 1, fps: paced && fps === q.fps ? fps * 1.5 : fps };
}
function adaptPhoneScreen(sh, feed, stats) {
  const full = stats.filter(s => s.view === 'full' && s.fps > 0);
  if (!full.length || !Number.isFinite(feed) || feed < 5) { sh.performance?.sample({ placeholder: true }); return false; }
  const q = sh.q;
  const governor = sh.performance ||= new ScreenPerformance({
    w: q.maxSide, h: Math.round(q.maxSide * 9 / 32) * 2, fps: q.fps, br: q.kbps * 1000,
  }, q.hint === 'detail' ? 'text' : 'game');
  const target = governor.quality().fps;
  const cpu = full.some(s => s.reason === 'cpu' ||
    (s.software && s.reason !== 'bandwidth' && feed >= target * 0.5 && s.fps < Math.min(target, feed) * 0.8));
  const result = governor.sample({reason:cpu ? 'cpu' : 'none', captureFps: feed,
    fps:Math.min(...full.map(s => s.fps)), placeholder: !cpu && full.every(s => s.reason === 'bandwidth')});
  if (!result) return false;
  governor.level = result.level;
  return true;
}
if (typeof module === 'object') Object.assign(module.exports, { adaptPhoneScreen, phoneQuality });
