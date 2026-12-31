import {
  ACCESSORY_COLOR_PRESETS,
  createDefaultAvatar,
  DEFAULT_PREFERRED_COLOR,
  EYE_IRIS_COLOR_PRESETS,
  HAIR_COLOR_PRESETS,
  HAIR_STYLES_WITH_LENGTH,
  normalizeHexColor,
  PREFERRED_COLOR_PRESETS,
  resolveAvatar,
  SKIN_AND_HEAD_COLOR_PRESETS,
  VALID_AVATAR_BANGS_STYLES,
  VALID_AVATAR_BEARD_STYLES,
  VALID_AVATAR_EYE_STYLES,
  VALID_AVATAR_EYEBROW_STYLES,
  VALID_AVATAR_GLASSES_STYLES,
  VALID_AVATAR_HAIR_STYLES,
  VALID_AVATAR_HAT_STYLES,
  VALID_AVATAR_HEAD_SHAPES,
  VALID_AVATAR_MOUSTACHE_STYLES,
  VALID_AVATAR_MOUTH_STYLES,
  VALID_AVATAR_SHOULDERS_STYLES,
  type AvatarConfig,
  type AvatarExpression,
  type ParametricAvatarConfig,
} from '../common/avatar.ts';
import { renderAvatar2D, renderAvatarToDataUrl } from '../common/avatar_2d.ts';
import { AvatarWebGLViewer } from '../common/avatar_webgl.ts';

export interface AvatarEditorState {
  avatar: ParametricAvatarConfig;
  preferredColor: string;
}

export interface AvatarEditorOptions {
  avatar?: AvatarConfig | null;
  preferredColor?: string | null;
  standalone?: boolean;
  onSave?: (state: AvatarEditorState) => Promise<void> | void;
  onCancel?: () => void;
}

export interface AvatarEditorInstance {
  setState(avatar?: AvatarConfig | null, preferredColor?: string | null): void;
  getState(): AvatarEditorState;
  destroy(): void;
}

type EditorTabId = 'head' | 'face' | 'hair' | 'accessories' | 'body';

const TAB_DEFS: readonly { id: EditorTabId; label: string }[] = [
  { id: 'head', label: 'Colour & Head' },
  { id: 'face', label: 'Face' },
  { id: 'hair', label: 'Hair' },
  { id: 'accessories', label: 'Accessories' },
  { id: 'body', label: 'Body' },
];

const LABELS: Record<string, string> = {
  none: 'None',
  round: 'Round',
  oval: 'Oval',
  square: 'Square',
  capsule: 'Capsule',
  pear: 'Pear',
  simple: 'Simple',
  smile: 'Smile',
  flat: 'Flat',
  open: 'Open',
  cat: 'Cat',
  dots: 'Dots',
  happy: 'Happy',
  sleepy: 'Sleepy',
  wide: 'Wide',
  arched: 'Arched',
  thick: 'Thick',
  raised: 'Raised',
  classic: 'Classic',
  chevron: 'Chevron',
  connected: 'Connected',
  handlebar: 'Handlebar',
  pencil: 'Pencil',
  stubble: 'Stubble',
  goatee: 'Goatee',
  full: 'Full',
  short: 'Short',
  messy: 'Messy',
  swept: 'Swept',
  tuft: 'Tuft',
  straight: 'Straight',
  wavy: 'Wavy',
  curly: 'Curly',
  ponytail: 'Ponytail',
  mohawk: 'Mohawk',
  bun: 'Bun',
  spiky: 'Spiky',
  side: 'Side Swept',
  curtain: 'Curtain',
  wispy: 'Wispy',
  sunglasses: 'Shades',
  cap: 'Cap',
  beanie: 'Beanie',
  tophat: 'Top Hat',
  crown: 'Crown',
  headphones: 'Headphones',
  halo: 'Halo',
  collared: 'Collared',
  hoodie: 'Hoodie',
};

function labelFor(value: string): string {
  return LABELS[value] ?? value.charAt(0).toUpperCase() + value.slice(1);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Mounts the interactive 3D + 2D parametric avatar editor into `container`.
 * Used both inside the Lobby `/avatar` screen and standalone `avatar-editor.html`.
 */
export function mountAvatarEditor(
  container: HTMLElement,
  options: AvatarEditorOptions = {}
): AvatarEditorInstance {
  let state: AvatarEditorState = {
    avatar: { ...createDefaultAvatar(), ...(options.avatar ?? {}) },
    preferredColor:
      normalizeHexColor(options.preferredColor) ?? DEFAULT_PREFERRED_COLOR,
  };
  let activeTab: EditorTabId = 'head';
  let talkingSim = false;
  let talkRafId: number | null = null;
  let expression: AvatarExpression = { mouthOpen: 0, blink: 0 };
  let blinkTimeoutId: number | null = null;
  let saving = false;

  container.innerHTML = '';

  const root = el('div', 'avatar-editor-layout');

  // ==================== LEFT: PREVIEW STAGE ====================
  const previewCard = el('div', 'card avatar-preview-panel');

  const stageWrap = el('div', 'avatar-stage-wrap');
  const glCanvas = el('canvas', 'avatar-3d-canvas');
  glCanvas.width = 480;
  glCanvas.height = 480;
  stageWrap.appendChild(glCanvas);

  const stageOverlay = el('div', 'avatar-stage-overlay');
  const dragHint = el('span', 'avatar-stage-hint', 'Drag to rotate 3D');
  const resetViewBtn = el('button', 'btn btn-secondary btn-xs', 'Reset View');
  resetViewBtn.type = 'button';
  stageOverlay.append(dragHint, resetViewBtn);
  stageWrap.appendChild(stageOverlay);
  previewCard.appendChild(stageWrap);

  // 2D portrait preview + talking-head controls
  const subPreviewRow = el('div', 'avatar-subpreview-row');

  const portraitBox = el('div', 'avatar-2d-box');
  const portraitCanvas = el('canvas', 'avatar-2d-canvas');
  portraitCanvas.width = 160;
  portraitCanvas.height = 160;
  const portraitCaption = el('span', 'avatar-2d-caption', '2D Talking Head');
  portraitBox.append(portraitCanvas, portraitCaption);

  const testBox = el('div', 'avatar-test-box');
  const testBtns = el('div', 'avatar-test-buttons');
  const talkBtn = el('button', 'btn btn-secondary btn-xs', 'Test Talking');
  talkBtn.type = 'button';
  const blinkBtn = el('button', 'btn btn-secondary btn-xs', 'Blink');
  blinkBtn.type = 'button';
  testBtns.append(talkBtn, blinkBtn);

  const mouthSliderLabel = el('label', 'avatar-slider-label');
  mouthSliderLabel.textContent = 'Voice Level: 0%';
  const mouthSlider = el('input', 'avatar-range');
  mouthSlider.type = 'range';
  mouthSlider.min = '0';
  mouthSlider.max = '100';
  mouthSlider.value = '0';
  testBox.append(testBtns, mouthSliderLabel, mouthSlider);

  subPreviewRow.append(portraitBox, testBox);
  previewCard.appendChild(subPreviewRow);

  // Standalone extras (Copy JSON / Download PNG)
  let standaloneTools: HTMLElement | null = null;
  let jsonPreviewPre: HTMLElement | null = null;
  if (options.standalone) {
    standaloneTools = el('div', 'avatar-standalone-tools');
    const copyJsonBtn = el('button', 'btn btn-secondary btn-xs', 'Copy JSON');
    copyJsonBtn.type = 'button';
    const downloadPngBtn = el(
      'button',
      'btn btn-secondary btn-xs',
      'Download 2D PNG'
    );
    downloadPngBtn.type = 'button';
    const toggleJsonBtn = el('button', 'btn btn-secondary btn-xs', 'Show JSON');
    toggleJsonBtn.type = 'button';
    standaloneTools.append(copyJsonBtn, downloadPngBtn, toggleJsonBtn);
    previewCard.appendChild(standaloneTools);

    jsonPreviewPre = el('pre', 'avatar-json-preview hidden');
    previewCard.appendChild(jsonPreviewPre);

    copyJsonBtn.addEventListener('click', async () => {
      const text = JSON.stringify(
        {
          preferredColor: state.preferredColor,
          avatar: state.avatar,
        },
        null,
        2
      );
      try {
        await navigator.clipboard.writeText(text);
        setStatus('Copied avatar recipe JSON to clipboard.', false);
      } catch {
        setStatus('Could not copy automatically — click Show JSON.', true);
      }
    });
    downloadPngBtn.addEventListener('click', () => {
      const url = renderAvatarToDataUrl(state.avatar, {
        preferredColor: state.preferredColor,
        expression,
        size: 256,
        circular: true,
      });
      if (!url) return;
      const a = document.createElement('a');
      a.href = url;
      a.download = 'lobby-avatar.png';
      a.click();
    });
    toggleJsonBtn.addEventListener('click', () => {
      if (!jsonPreviewPre) return;
      const willShow = jsonPreviewPre.classList.contains('hidden');
      jsonPreviewPre.classList.toggle('hidden', !willShow);
      toggleJsonBtn.textContent = willShow ? 'Hide JSON' : 'Show JSON';
      if (willShow) updateJsonPreview();
    });
  }

  // ==================== RIGHT: CONTROLS PANEL ====================
  const controlsCard = el('div', 'card avatar-controls-panel');

  const tabBar = el('div', 'avatar-tabs');
  const tabButtons = new Map<EditorTabId, HTMLButtonElement>();
  const tabPanels = new Map<EditorTabId, HTMLElement>();

  for (const tab of TAB_DEFS) {
    const btn = el('button', 'avatar-tab-btn', tab.label);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      activeTab = tab.id;
      syncTabs();
    });
    tabButtons.set(tab.id, btn);
    tabBar.appendChild(btn);
  }
  controlsCard.appendChild(tabBar);

  const panelsWrap = el('div', 'avatar-panels-wrap');
  controlsCard.appendChild(panelsWrap);

  // Registry of sync callbacks so UI updates smoothly without destroying DOM
  const syncCallbacks: Array<() => void> = [];

  function addChoiceGroup<T extends string>(
    panel: HTMLElement,
    title: string,
    values: readonly T[],
    getCurrent: () => T,
    onSelect: (val: T) => void
  ): HTMLElement {
    const group = el('div', 'avatar-control-group');
    group.appendChild(el('div', 'avatar-control-title', title));
    const grid = el('div', 'avatar-choice-grid');
    const btns = new Map<T, HTMLButtonElement>();
    for (const val of values) {
      const btn = el('button', 'avatar-choice-btn', labelFor(val));
      btn.type = 'button';
      btn.addEventListener('click', () => {
        onSelect(val);
        onStateChanged();
      });
      btns.set(val, btn);
      grid.appendChild(btn);
    }
    group.appendChild(grid);
    panel.appendChild(group);

    syncCallbacks.push(() => {
      const current = getCurrent();
      for (const [val, btn] of btns) {
        btn.classList.toggle('active', val === current);
      }
    });
    return group;
  }

  function addColorGroup(
    panel: HTMLElement,
    title: string,
    presets: readonly string[],
    getValue: () => string | null,
    getResolvedValue: () => string,
    onChange: (hex: string | null) => void,
    optionsCfg?: { autoLabel?: string }
  ): HTMLElement {
    const group = el('div', 'avatar-control-group');
    const headerRow = el('div', 'avatar-control-header');
    headerRow.appendChild(el('div', 'avatar-control-title', title));

    let autoCheckbox: HTMLInputElement | null = null;
    if (optionsCfg?.autoLabel) {
      const autoLabel = el('label', 'avatar-inline-toggle');
      autoCheckbox = el('input');
      autoCheckbox.type = 'checkbox';
      autoCheckbox.addEventListener('change', () => {
        if (autoCheckbox!.checked) {
          onChange(null);
        } else {
          onChange(getResolvedValue());
        }
        onStateChanged();
      });
      autoLabel.append(autoCheckbox, document.createTextNode(optionsCfg.autoLabel));
      headerRow.appendChild(autoLabel);
    }
    group.appendChild(headerRow);

    const swatchRow = el('div', 'color-swatch-row');
    const swatchBtns: Array<{ hex: string; btn: HTMLButtonElement }> = [];
    for (const hex of presets) {
      const btn = el('button', 'color-swatch-btn');
      btn.type = 'button';
      btn.style.backgroundColor = hex;
      btn.title = hex;
      btn.setAttribute('aria-label', `Color ${hex}`);
      btn.addEventListener('click', () => {
        onChange(hex);
        onStateChanged();
      });
      swatchBtns.push({ hex: hex.toLowerCase(), btn });
      swatchRow.appendChild(btn);
    }

    const customWrap = el('label', 'color-custom-wrap');
    customWrap.title = 'Custom colour';
    const customInput = el('input', 'color-custom-input');
    customInput.type = 'color';
    customInput.addEventListener('input', () => {
      onChange(customInput.value.toLowerCase());
      onStateChanged();
    });
    const hexBadge = el('span', 'color-hex-badge');
    customWrap.append(customInput, hexBadge);
    swatchRow.appendChild(customWrap);

    group.appendChild(swatchRow);
    panel.appendChild(group);

    syncCallbacks.push(() => {
      const raw = getValue();
      const resolved = getResolvedValue().toLowerCase();
      if (autoCheckbox) {
        autoCheckbox.checked = raw === null;
      }
      swatchRow.classList.toggle('is-auto', raw === null && Boolean(autoCheckbox));
      customInput.value = resolved;
      hexBadge.textContent = raw === null && autoCheckbox ? 'Auto' : resolved;
      for (const item of swatchBtns) {
        item.btn.classList.toggle(
          'active',
          (raw !== null || !autoCheckbox) && item.hex === resolved
        );
      }
    });
    return group;
  }

  function addSliderGroup(
    panel: HTMLElement,
    title: string,
    min: number,
    max: number,
    step: number,
    getValue: () => number,
    onChange: (val: number) => void,
    formatValue: (val: number) => string = (v) => `${Math.round(v * 100)}%`
  ): HTMLElement {
    const group = el('div', 'avatar-control-group');
    const headerRow = el('div', 'avatar-control-header');
    headerRow.appendChild(el('div', 'avatar-control-title', title));
    const valEl = el('span', 'avatar-slider-value');
    headerRow.appendChild(valEl);
    group.appendChild(headerRow);

    const slider = el('input', 'avatar-range');
    slider.type = 'range';
    slider.min = String(min);
    slider.max = String(max);
    slider.step = String(step);
    slider.addEventListener('input', () => {
      onChange(parseFloat(slider.value));
      onStateChanged();
    });
    group.appendChild(slider);
    panel.appendChild(group);

    syncCallbacks.push(() => {
      const v = getValue();
      slider.value = String(v);
      valEl.textContent = formatValue(v);
    });
    return group;
  }

  // --- Tab 1: Colour & Head ---
  const headPanel = el('div', 'avatar-tab-panel');
  tabPanels.set('head', headPanel);
  panelsWrap.appendChild(headPanel);

  addColorGroup(
    headPanel,
    'Preferred Player Colour (used in games & default avatar)',
    PREFERRED_COLOR_PRESETS,
    () => state.preferredColor,
    () => state.preferredColor,
    (hex) => {
      if (hex) state.preferredColor = hex;
    }
  );
  addColorGroup(
    headPanel,
    'Head Colour',
    SKIN_AND_HEAD_COLOR_PRESETS,
    () => state.avatar.headColor,
    () => resolveAvatar(state.avatar, state.preferredColor).headColor,
    (hex) => {
      state.avatar.headColor = hex;
    },
    { autoLabel: 'Match preferred colour' }
  );
  addChoiceGroup(
    headPanel,
    'Head Shape',
    VALID_AVATAR_HEAD_SHAPES,
    () => state.avatar.headShape,
    (val) => {
      state.avatar.headShape = val;
    }
  );
  addSliderGroup(
    headPanel,
    'Head Width',
    0.85,
    1.15,
    0.01,
    () => state.avatar.headWidth,
    (v) => {
      state.avatar.headWidth = v;
    }
  );
  addSliderGroup(
    headPanel,
    'Head Height',
    0.85,
    1.15,
    0.01,
    () => state.avatar.headHeight,
    (v) => {
      state.avatar.headHeight = v;
    }
  );

  // --- Tab 2: Face ---
  const facePanel = el('div', 'avatar-tab-panel');
  tabPanels.set('face', facePanel);
  panelsWrap.appendChild(facePanel);

  addChoiceGroup(
    facePanel,
    'Mouth',
    VALID_AVATAR_MOUTH_STYLES,
    () => state.avatar.mouth,
    (val) => {
      state.avatar.mouth = val;
    }
  );
  addChoiceGroup(
    facePanel,
    'Eyes',
    VALID_AVATAR_EYE_STYLES,
    () => state.avatar.eyes,
    (val) => {
      state.avatar.eyes = val;
    }
  );
  const eyeSizeGroup = addSliderGroup(
    facePanel,
    'Eye Size',
    0.75,
    1.3,
    0.01,
    () => state.avatar.eyeSize,
    (v) => {
      state.avatar.eyeSize = v;
    }
  );
  const eyeSpacingGroup = addSliderGroup(
    facePanel,
    'Eye Spacing',
    0.8,
    1.25,
    0.01,
    () => state.avatar.eyeSpacing,
    (v) => {
      state.avatar.eyeSpacing = v;
    }
  );
  addChoiceGroup(
    facePanel,
    'Eyebrows',
    VALID_AVATAR_EYEBROW_STYLES,
    () => state.avatar.eyebrows,
    (val) => {
      state.avatar.eyebrows = val;
    }
  );
  addChoiceGroup(
    facePanel,
    'Moustache',
    VALID_AVATAR_MOUSTACHE_STYLES,
    () => state.avatar.moustache,
    (val) => {
      state.avatar.moustache = val;
    }
  );
  addChoiceGroup(
    facePanel,
    'Beard',
    VALID_AVATAR_BEARD_STYLES,
    () => state.avatar.beard,
    (val) => {
      state.avatar.beard = val;
    }
  );
  const facialHairColorGroup = addColorGroup(
    facePanel,
    'Facial Hair Colour',
    HAIR_COLOR_PRESETS,
    () => state.avatar.facialHairColor,
    () => resolveAvatar(state.avatar, state.preferredColor).facialHairColor,
    (hex) => {
      state.avatar.facialHairColor = hex;
    },
    { autoLabel: 'Match hair colour' }
  );
  const eyeColorGroup = addColorGroup(
    facePanel,
    'Eye Colour (Iris Ring)',
    EYE_IRIS_COLOR_PRESETS,
    () => state.avatar.eyeColor,
    () => state.avatar.eyeColor ?? '#3b82f6',
    (hex) => {
      state.avatar.eyeColor = hex;
    },
    { autoLabel: 'Default (black)' }
  );

  syncCallbacks.push(() => {
    const showEyeSliders = state.avatar.eyes !== 'none';
    const supportsIris =
      state.avatar.eyes === 'dots' ||
      state.avatar.eyes === 'oval' ||
      state.avatar.eyes === 'wide';
    const hasFacialHair =
      state.avatar.moustache !== 'none' || state.avatar.beard !== 'none';
    eyeSizeGroup.classList.toggle('hidden', !showEyeSliders);
    eyeSpacingGroup.classList.toggle('hidden', !showEyeSliders);
    eyeColorGroup.classList.toggle('hidden', !supportsIris);
    facialHairColorGroup.classList.toggle('hidden', !hasFacialHair);
  });

  // --- Tab 3: Hair ---
  const hairPanel = el('div', 'avatar-tab-panel');
  tabPanels.set('hair', hairPanel);
  panelsWrap.appendChild(hairPanel);

  addChoiceGroup(
    hairPanel,
    'Hair Style',
    VALID_AVATAR_HAIR_STYLES,
    () => state.avatar.hair,
    (val) => {
      state.avatar.hair = val;
    }
  );
  const hairLengthGroup = addSliderGroup(
    hairPanel,
    'Hair Length',
    0,
    1,
    0.05,
    () => state.avatar.hairLength,
    (v) => {
      state.avatar.hairLength = v;
    },
    (v) => (v < 0.25 ? 'Short' : v < 0.72 ? 'Medium' : 'Long')
  );
  const bangsGroup = addChoiceGroup(
    hairPanel,
    'Bangs',
    VALID_AVATAR_BANGS_STYLES,
    () => state.avatar.bangs,
    (val) => {
      state.avatar.bangs = val;
    }
  );
  const hairColorGroup = addColorGroup(
    hairPanel,
    'Hair Colour',
    HAIR_COLOR_PRESETS,
    () => state.avatar.hairColor,
    () => resolveAvatar(state.avatar, state.preferredColor).hairColor,
    (hex) => {
      state.avatar.hairColor = hex;
    },
    { autoLabel: 'Auto' }
  );
  syncCallbacks.push(() => {
    const hasHair = state.avatar.hair !== 'none';
    const supportsLength = HAIR_STYLES_WITH_LENGTH.includes(state.avatar.hair);
    hairLengthGroup.classList.toggle('hidden', !supportsLength);
    bangsGroup.classList.toggle('hidden', !hasHair);
    hairColorGroup.classList.toggle('hidden', !hasHair);
  });

  // --- Tab 4: Accessories ---
  const accPanel = el('div', 'avatar-tab-panel');
  tabPanels.set('accessories', accPanel);
  panelsWrap.appendChild(accPanel);

  addChoiceGroup(
    accPanel,
    'Glasses',
    VALID_AVATAR_GLASSES_STYLES,
    () => state.avatar.glasses,
    (val) => {
      state.avatar.glasses = val;
    }
  );
  addColorGroup(
    accPanel,
    'Glasses Colour',
    ACCESSORY_COLOR_PRESETS,
    () => state.avatar.glassesColor,
    () => resolveAvatar(state.avatar, state.preferredColor).glassesColor,
    (hex) => {
      state.avatar.glassesColor = hex;
    },
    { autoLabel: 'Auto' }
  );
  addChoiceGroup(
    accPanel,
    'Hat / Headwear',
    VALID_AVATAR_HAT_STYLES,
    () => state.avatar.hat,
    (val) => {
      state.avatar.hat = val;
    }
  );
  addColorGroup(
    accPanel,
    'Hat Colour',
    ACCESSORY_COLOR_PRESETS,
    () => state.avatar.hatColor,
    () => resolveAvatar(state.avatar, state.preferredColor).hatColor,
    (hex) => {
      state.avatar.hatColor = hex;
    },
    { autoLabel: 'Auto' }
  );

  // --- Tab 5: Body ---
  const bodyPanel = el('div', 'avatar-tab-panel');
  tabPanels.set('body', bodyPanel);
  panelsWrap.appendChild(bodyPanel);

  addChoiceGroup(
    bodyPanel,
    'Shoulders / Bust',
    VALID_AVATAR_SHOULDERS_STYLES,
    () => state.avatar.shoulders,
    (val) => {
      state.avatar.shoulders = val;
    }
  );
  addColorGroup(
    bodyPanel,
    'Shirt Colour',
    PREFERRED_COLOR_PRESETS,
    () => state.avatar.shirtColor,
    () => resolveAvatar(state.avatar, state.preferredColor).shirtColor,
    (hex) => {
      state.avatar.shirtColor = hex;
    },
    { autoLabel: 'Auto' }
  );

  // Footer actions
  const footer = el('div', 'avatar-editor-footer');
  const statusEl = el('p', 'avatar-editor-status message');
  const footerBtns = el('div', 'avatar-footer-buttons');

  const resetBtn = el(
    'button',
    'btn btn-secondary btn-small',
    'Reset to Neutral Default'
  );
  resetBtn.type = 'button';

  const saveBtn = el(
    'button',
    'btn btn-primary btn-small',
    options.standalone ? 'Save Locally' : 'Save Avatar'
  );
  saveBtn.type = 'button';

  footerBtns.append(resetBtn);
  if (options.onCancel) {
    const cancelBtn = el('button', 'btn btn-secondary btn-small', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => options.onCancel?.());
    footerBtns.append(cancelBtn);
  }
  footerBtns.append(saveBtn);
  footer.append(statusEl, footerBtns);
  controlsCard.appendChild(footer);

  root.append(previewCard, controlsCard);
  container.appendChild(root);

  // ==================== VIEWERS & ANIMATION ====================
  const viewer = new AvatarWebGLViewer(glCanvas, {
    avatar: state.avatar,
    preferredColor: state.preferredColor,
    expression,
    interactive: true,
    idleMotion: true,
  });

  if (!viewer.isWebGL) {
    dragHint.textContent = '2D Preview (WebGL unavailable)';
  }

  function renderPortrait(): void {
    const ctx = portraitCanvas.getContext('2d');
    if (!ctx) return;
    renderAvatar2D(ctx, state.avatar, {
      preferredColor: state.preferredColor,
      expression,
      circular: true,
      background: 'auto',
    });
  }

  function updateJsonPreview(): void {
    if (!jsonPreviewPre || jsonPreviewPre.classList.contains('hidden')) return;
    jsonPreviewPre.textContent = JSON.stringify(
      {
        preferredColor: state.preferredColor,
        avatar: state.avatar,
      },
      null,
      2
    );
  }

  function setStatus(text: string, isError: boolean): void {
    statusEl.textContent = text;
    statusEl.classList.toggle('error', isError);
  }

  function syncTabs(): void {
    for (const [id, btn] of tabButtons) {
      btn.classList.toggle('active', id === activeTab);
    }
    for (const [id, panel] of tabPanels) {
      panel.classList.toggle('hidden', id !== activeTab);
    }
  }

  function syncAllControls(): void {
    for (const cb of syncCallbacks) {
      cb();
    }
  }

  function onStateChanged(): void {
    viewer.setAvatar(state.avatar, state.preferredColor);
    renderPortrait();
    syncAllControls();
    updateJsonPreview();
    setStatus('', false);
  }

  function applyExpression(): void {
    viewer.setExpression(expression);
    renderPortrait();
  }

  // Talking / blink test interactions
  function stopTalkingSim(): void {
    talkingSim = false;
    talkBtn.classList.remove('active');
    talkBtn.textContent = 'Test Talking';
    if (talkRafId !== null) {
      cancelAnimationFrame(talkRafId);
      talkRafId = null;
    }
    expression = { ...expression, mouthOpen: parseInt(mouthSlider.value, 10) / 100 };
    applyExpression();
  }

  function startTalkingSim(): void {
    talkingSim = true;
    talkBtn.classList.add('active');
    talkBtn.textContent = 'Stop Talking';
    const startMs = performance.now();
    const tick = () => {
      if (!talkingSim) return;
      const t = (performance.now() - startMs) / 1000;
      const env =
        Math.max(
          0,
          Math.sin(t * 9.5) * 0.45 +
            Math.sin(t * 15.3) * 0.3 +
            Math.sin(t * 4.2) * 0.25 +
            0.25
        );
      const level = Math.max(0, Math.min(1, env));
      const blinkCycle = t % 3.8;
      const blinkVal =
        blinkCycle > 3.62 ? Math.sin(((blinkCycle - 3.62) / 0.18) * Math.PI) : 0;
      expression = { ...expression, mouthOpen: level, blink: blinkVal };
      mouthSlider.value = String(Math.round(level * 100));
      mouthSliderLabel.textContent = `Voice Level: ${Math.round(level * 100)}%`;
      applyExpression();
      talkRafId = requestAnimationFrame(tick);
    };
    talkRafId = requestAnimationFrame(tick);
  }

  talkBtn.addEventListener('click', () => {
    if (talkingSim) {
      stopTalkingSim();
    } else {
      startTalkingSim();
    }
  });

  mouthSlider.addEventListener('input', () => {
    if (talkingSim) {
      stopTalkingSim();
    }
    const pct = parseInt(mouthSlider.value, 10) || 0;
    mouthSliderLabel.textContent = `Voice Level: ${pct}%`;
    expression = { ...expression, mouthOpen: pct / 100 };
    applyExpression();
  });

  blinkBtn.addEventListener('click', () => {
    if (blinkTimeoutId !== null) {
      window.clearTimeout(blinkTimeoutId);
    }
    expression = { ...expression, blink: 1 };
    applyExpression();
    blinkTimeoutId = window.setTimeout(() => {
      expression = { ...expression, blink: 0 };
      applyExpression();
      blinkTimeoutId = null;
    }, 180);
  });

  resetViewBtn.addEventListener('click', () => {
    viewer.resetView();
  });

  resetBtn.addEventListener('click', () => {
    state = {
      avatar: createDefaultAvatar(),
      preferredColor: state.preferredColor,
    };
    onStateChanged();
    setStatus('Reset to neutral default avatar (uses your preferred colour).', false);
  });

  saveBtn.addEventListener('click', async () => {
    if (saving) return;
    saving = true;
    saveBtn.disabled = true;
    try {
      await options.onSave?.({
        avatar: { ...state.avatar },
        preferredColor: state.preferredColor,
      });
      if (options.standalone) {
        setStatus('Saved locally in this browser.', false);
      }
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : 'Failed to save avatar.',
        true
      );
    } finally {
      saving = false;
      saveBtn.disabled = false;
    }
  });

  syncTabs();
  syncAllControls();
  renderPortrait();
  updateJsonPreview();

  return {
    setState(nextAvatar, nextPreferredColor) {
      state = {
        avatar: { ...createDefaultAvatar(), ...(nextAvatar ?? {}) },
        preferredColor:
          normalizeHexColor(nextPreferredColor) ?? DEFAULT_PREFERRED_COLOR,
      };
      onStateChanged();
    },
    getState() {
      return {
        avatar: { ...state.avatar },
        preferredColor: state.preferredColor,
      };
    },
    destroy() {
      stopTalkingSim();
      if (blinkTimeoutId !== null) {
        window.clearTimeout(blinkTimeoutId);
        blinkTimeoutId = null;
      }
      viewer.destroy();
    },
  };
}
