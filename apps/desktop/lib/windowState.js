// Remembered window position and size, kept inside what is visible now.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = { width: 1280, height: 840, maximized: false, fullScreen: false };
const MIN = { width: 720, height: 520 };

function intersects(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * Fits saved bounds to the displays that exist now (`displays`: work areas).
 * A window saved on a monitor that is gone, or mostly off-screen, is
 * centred on the first display; a window larger than the display shrinks.
 */
function clampToDisplays(saved, displays) {
  const state = { ...DEFAULTS, ...(saved && typeof saved === 'object' ? saved : {}) };
  for (const key of ['width', 'height', 'x', 'y']) if (state[key] !== undefined && !Number.isFinite(state[key])) delete state[key];
  state.width = Math.max(MIN.width, Math.round(state.width ?? DEFAULTS.width));
  state.height = Math.max(MIN.height, Math.round(state.height ?? DEFAULTS.height));
  state.maximized = state.maximized === true;
  state.fullScreen = state.fullScreen === true;
  if (!Array.isArray(displays) || displays.length === 0) {
    delete state.x;
    delete state.y;
    return state;
  }
  const hasPosition = Number.isFinite(state.x) && Number.isFinite(state.y);
  let target = displays[0];
  if (hasPosition) {
    let best = 0;
    for (const d of displays) {
      const area = intersects(state, d);
      if (area > best) [best, target] = [area, d];
    }
    // Usable only if a real part of the window, including its title bar, is on a display.
    const visible = best >= Math.min(state.width * state.height * 0.3, 200 * 100) && state.y >= target.y - 1;
    if (!visible) {
      delete state.x;
      delete state.y;
    }
  }
  state.width = Math.max(Math.min(state.width, target.width), Math.min(MIN.width, target.width));
  state.height = Math.max(Math.min(state.height, target.height), Math.min(MIN.height, target.height));
  if (Number.isFinite(state.x) && Number.isFinite(state.y)) {
    state.x = Math.round(Math.min(Math.max(state.x, target.x), target.x + target.width - state.width));
    state.y = Math.round(Math.min(Math.max(state.y, target.y), target.y + target.height - state.height));
  } else {
    state.x = Math.round(target.x + (target.width - state.width) / 2);
    state.y = Math.round(target.y + (target.height - state.height) / 2);
  }
  return state;
}

function loadWindowState(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function saveWindowState(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
    fs.renameSync(`${file}.tmp`, file);
  } catch {
    // Losing the window position is harmless.
  }
}

module.exports = { clampToDisplays, loadWindowState, saveWindowState, DEFAULTS, MIN };
