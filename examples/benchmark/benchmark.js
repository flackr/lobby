/* global lobby */
(function () {
  'use strict';

  const PRESETS = {
    quick: { warmup: 25, iterations: 200, batchIterations: 30 },
    standard: { warmup: 50, iterations: 600, batchIterations: 80 },
    thorough: { warmup: 100, iterations: 1500, batchIterations: 150 },
  };

  const FRAME_BUDGET_MS = 1000 / 60; // 16.6667 ms
  const PEER_COUNTS = [2, 4, 8, 10];
  const BATCH_VERIFY_SIZE = 9; // 10-player room: 9 remote peers per tick
  const textEncoder = new TextEncoder();

  const SMALL_PAYLOAD = {
    op: 'set',
    path: ['inputs', 'p1'],
    tick: 14829,
    buttons: 5,
    aimX: 0.7342,
    aimY: -0.6789,
    hlc: '0001797960104095:0000:c-4c3f4eb180244879',
  };

  const MEDIUM_PAYLOAD = {
    op: 'patch',
    path: ['world', 'entities'],
    tick: 14829,
    hlc: '0001797960104095:0001:c-4c3f4eb180244879',
    entities: Array.from({ length: 12 }, (_, i) => ({
      id: `e-${i}`,
      x: Number((i * 13.75 - 40).toFixed(3)),
      y: Number((i * 7.25 + 12).toFixed(3)),
      vx: Number((Math.sin(i) * 4.5).toFixed(3)),
      vy: Number((Math.cos(i) * 4.5).toFixed(3)),
      hp: 100 - i * 3,
      state: i % 2 === 0 ? 'skating' : 'shooting',
    })),
  };

  const btnRun = document.getElementById('btn-run');
  const btnCopyMd = document.getElementById('btn-copy-md');
  const copyFeedback = document.getElementById('copy-feedback');
  const presetSelect = document.getElementById('preset-select');
  const progressFill = document.getElementById('progress-fill');
  const statusText = document.getElementById('status-text');
  const elapsedText = document.getElementById('elapsed-text');
  const errorBox = document.getElementById('error-box');
  const resultsSection = document.getElementById('results-section');
  const envGrid = document.getElementById('env-grid');
  const tableSmall = document.getElementById('table-small');
  const tableMedium = document.getElementById('table-medium');
  const tableBudget = document.getElementById('table-budget');
  const markdownOutput = document.getElementById('markdown-output');

  let lastMarkdownReport = '';

  function yieldFrame() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function setProgress(fraction, message) {
    progressFill.style.width = `${Math.max(0, Math.min(100, fraction * 100)).toFixed(1)}%`;
    if (message) {
      statusText.textContent = message;
    }
  }

  function getEnvInfo() {
    const uaData = navigator.userAgentData;
    const brands =
      uaData && Array.isArray(uaData.brands)
        ? uaData.brands
            .filter((b) => !b.brand.startsWith('Not'))
            .map((b) => `${b.brand} ${b.version}`)
            .join(', ')
        : '';
    return {
      userAgent: navigator.userAgent,
      platform:
        (uaData && uaData.platform) || navigator.platform || 'unknown',
      mobile: uaData ? String(Boolean(uaData.mobile)) : /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? 'true' : 'false',
      brands: brands || 'n/a',
      cores: navigator.hardwareConcurrency || 'unknown',
      memoryGb: navigator.deviceMemory ? `${navigator.deviceMemory} GB` : 'n/a',
      secureContext: String(Boolean(window.isSecureContext)),
      subtleCrypto: String(Boolean(window.crypto && window.crypto.subtle)),
      lobbySdkLoaded: String(
        typeof window.lobby === 'object' &&
          typeof window.lobby.signEnvelope === 'function'
      ),
      smallBytes: textEncoder.encode(JSON.stringify(SMALL_PAYLOAD)).length,
      mediumBytes: textEncoder.encode(JSON.stringify(MEDIUM_PAYLOAD)).length,
    };
  }

  function renderEnvInfo(env) {
    const items = [
      ['Platform', `${env.platform} (mobile: ${env.mobile})`],
      ['Browser', env.brands !== 'n/a' ? env.brands : env.userAgent],
      ['CPU / Memory', `${env.cores} logical cores · RAM ${env.memoryGb}`],
      [
        'Web Crypto / SDK',
        `secure=${env.secureContext} · subtle=${env.subtleCrypto} · lobby=${env.lobbySdkLoaded}`,
      ],
      [
        'Payload Sizes',
        `Small ${env.smallBytes} B · Medium ${env.mediumBytes} B`,
      ],
    ];
    envGrid.innerHTML = '';
    for (const [k, v] of items) {
      const div = document.createElement('div');
      div.className = 'env-item';
      const spanK = document.createElement('span');
      spanK.className = 'k';
      spanK.textContent = k;
      const spanV = document.createElement('span');
      spanV.className = 'v';
      spanV.textContent = v;
      div.appendChild(spanK);
      div.appendChild(spanV);
      envGrid.appendChild(div);
    }
  }

  function summarizeSamples(samplesMs, totalWallMs) {
    const sorted = samplesMs.slice().sort((a, b) => a - b);
    const n = sorted.length;
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const avgMs = sum / n;
    const p50Ms = sorted[Math.floor(n * 0.5)];
    const p95Ms = sorted[Math.min(n - 1, Math.floor(n * 0.95))];
    const opsPerSec = totalWallMs > 0 ? (n * 1000) / totalWallMs : 0;
    return {
      avgUs: avgMs * 1000,
      p50Us: p50Ms * 1000,
      p95Us: p95Ms * 1000,
      wallAvgUs: (totalWallMs / n) * 1000,
      opsPerSec,
    };
  }

  async function measureAsync(fn, warmup, iterations) {
    for (let i = 0; i < warmup; i++) {
      await fn();
    }
    const samples = new Array(iterations);
    const wallStart = performance.now();
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      await fn();
      samples[i] = performance.now() - t0;
    }
    const wallMs = performance.now() - wallStart;
    return summarizeSamples(samples, wallMs);
  }

  function measureSync(fn, warmup, iterations) {
    // Run sync operations in small inner loops so timer coarsening (e.g. 100µs in browsers)
    // still yields accurate average latency.
    const inner = 25;
    for (let i = 0; i < warmup; i++) {
      fn();
    }
    const samples = new Array(iterations);
    const wallStart = performance.now();
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      for (let j = 0; j < inner; j++) {
        fn();
      }
      samples[i] = (performance.now() - t0) / inner;
    }
    const wallMs = performance.now() - wallStart;
    return summarizeSamples(samples, wallMs / inner);
  }

  async function detectEd25519(subtle) {
    try {
      const kp = await subtle.generateKey({ name: 'Ed25519' }, false, [
        'sign',
        'verify',
      ]);
      const data = textEncoder.encode('probe');
      const sig = await subtle.sign({ name: 'Ed25519' }, kp.privateKey, data);
      const ok = await subtle.verify(
        { name: 'Ed25519' },
        kp.publicKey,
        sig,
        data
      );
      return ok ? kp : null;
    } catch {
      return null;
    }
  }

  async function benchmarkPayload(label, payload, preset, progressBase, progressSpan) {
    const subtle = window.crypto.subtle;
    const rawBytes = textEncoder.encode(JSON.stringify(payload));
    const jsonStr = JSON.stringify(payload);
    const rows = [];
    let step = 0;
    const totalSteps = 7;
    const advance = async (msg) => {
      step += 1;
      setProgress(progressBase + (step / totalSteps) * progressSpan, `${label}: ${msg}`);
      await yieldFrame();
    };

    // 1. Lobby production ECDSA P-256 envelope (canonicalize + signEnvelope / verifyEnvelope)
    await advance('ECDSA P-256 (Lobby envelope)...');
    const lobbyKeyPair = await lobby.generateSigningKeyPair(subtle, {
      algorithm: 'ECDSA-P256',
    });
    const lobbyPub = await lobby.importPublicKey(
      lobbyKeyPair.publicKeyJwk,
      subtle,
      'ECDSA-P256'
    );
    const sampleEnvelope = await lobby.signEnvelope(
      42,
      'bench-kid-1',
      payload,
      lobbyKeyPair.privateKey,
      subtle
    );
    if (
      !(await lobby.verifyEnvelope(sampleEnvelope, lobbyPub, 42, subtle))
    ) {
      throw new Error('Lobby ECDSA envelope self-check failed');
    }
    const ecdsaEnvSign = await measureAsync(
      () =>
        lobby.signEnvelope(
          42,
          'bench-kid-1',
          payload,
          lobbyKeyPair.privateKey,
          subtle
        ),
      preset.warmup,
      preset.iterations
    );
    const ecdsaEnvVerify = await measureAsync(
      () => lobby.verifyEnvelope(sampleEnvelope, lobbyPub, 42, subtle),
      preset.warmup,
      preset.iterations
    );
    const ecdsaEnvBatchVerify = await measureAsync(
      () =>
        Promise.all(
          Array.from({ length: BATCH_VERIFY_SIZE }, () =>
            lobby.verifyEnvelope(sampleEnvelope, lobbyPub, 42, subtle)
          )
        ),
      Math.max(10, Math.floor(preset.warmup / 3)),
      preset.batchIterations
    );
    rows.push({
      id: 'ecdsa-lobby',
      name: 'ECDSA P-256 (Lobby envelope)',
      supported: true,
      sign: ecdsaEnvSign,
      verify: ecdsaEnvVerify,
      batchVerify9: ecdsaEnvBatchVerify,
    });

    // 2. Raw ECDSA P-256 (SubtleCrypto sign/verify on pre-encoded bytes)
    await advance('ECDSA P-256 (raw Web Crypto)...');
    const ecdsaParams = { name: 'ECDSA', hash: 'SHA-256' };
    const rawEcdsaSig = await subtle.sign(
      ecdsaParams,
      lobbyKeyPair.privateKey,
      rawBytes
    );
    const ecdsaRawSign = await measureAsync(
      () => subtle.sign(ecdsaParams, lobbyKeyPair.privateKey, rawBytes),
      preset.warmup,
      preset.iterations
    );
    const ecdsaRawVerify = await measureAsync(
      () => subtle.verify(ecdsaParams, lobbyPub, rawEcdsaSig, rawBytes),
      preset.warmup,
      preset.iterations
    );
    const ecdsaRawBatchVerify = await measureAsync(
      () =>
        Promise.all(
          Array.from({ length: BATCH_VERIFY_SIZE }, () =>
            subtle.verify(ecdsaParams, lobbyPub, rawEcdsaSig, rawBytes)
          )
        ),
      Math.max(10, Math.floor(preset.warmup / 3)),
      preset.batchIterations
    );
    rows.push({
      id: 'ecdsa-raw',
      name: 'ECDSA P-256 (raw Web Crypto)',
      supported: true,
      sign: ecdsaRawSign,
      verify: ecdsaRawVerify,
      batchVerify9: ecdsaRawBatchVerify,
    });

    // 3. Ed25519 (Lobby envelope + raw Web Crypto, if supported)
    await advance('Ed25519 (Lobby envelope)...');
    const edKeyPair = await detectEd25519(subtle);
    if (edKeyPair) {
      const lobbyEdPair = await lobby.generateSigningKeyPair(subtle, {
        algorithm: 'Ed25519',
      });
      const lobbyEdPub = await lobby.importPublicKey(
        lobbyEdPair.publicKeyJwk,
        subtle,
        'Ed25519'
      );
      const sampleEdEnvelope = await lobby.signEnvelope(
        42,
        'bench-ed-kid-1',
        payload,
        lobbyEdPair.privateKey,
        subtle
      );
      if (
        !(await lobby.verifyEnvelope(sampleEdEnvelope, lobbyEdPub, 42, subtle))
      ) {
        throw new Error('Lobby Ed25519 envelope self-check failed');
      }
      const edEnvSign = await measureAsync(
        () =>
          lobby.signEnvelope(
            42,
            'bench-ed-kid-1',
            payload,
            lobbyEdPair.privateKey,
            subtle
          ),
        preset.warmup,
        preset.iterations
      );
      const edEnvVerify = await measureAsync(
        () => lobby.verifyEnvelope(sampleEdEnvelope, lobbyEdPub, 42, subtle),
        preset.warmup,
        preset.iterations
      );
      const edEnvBatchVerify = await measureAsync(
        () =>
          Promise.all(
            Array.from({ length: BATCH_VERIFY_SIZE }, () =>
              lobby.verifyEnvelope(sampleEdEnvelope, lobbyEdPub, 42, subtle)
            )
          ),
        Math.max(10, Math.floor(preset.warmup / 3)),
        preset.batchIterations
      );
      rows.push({
        id: 'ed25519-lobby',
        name: 'Ed25519 (Lobby envelope)',
        supported: true,
        sign: edEnvSign,
        verify: edEnvVerify,
        batchVerify9: edEnvBatchVerify,
      });

      await advance('Ed25519 (raw Web Crypto)...');
      const edSig = await subtle.sign(
        { name: 'Ed25519' },
        edKeyPair.privateKey,
        rawBytes
      );
      const edSign = await measureAsync(
        () => subtle.sign({ name: 'Ed25519' }, edKeyPair.privateKey, rawBytes),
        preset.warmup,
        preset.iterations
      );
      const edVerify = await measureAsync(
        () =>
          subtle.verify(
            { name: 'Ed25519' },
            edKeyPair.publicKey,
            edSig,
            rawBytes
          ),
        preset.warmup,
        preset.iterations
      );
      const edBatchVerify = await measureAsync(
        () =>
          Promise.all(
            Array.from({ length: BATCH_VERIFY_SIZE }, () =>
              subtle.verify(
                { name: 'Ed25519' },
                edKeyPair.publicKey,
                edSig,
                rawBytes
              )
            )
          ),
        Math.max(10, Math.floor(preset.warmup / 3)),
        preset.batchIterations
      );
      rows.push({
        id: 'ed25519',
        name: 'Ed25519 (raw Web Crypto)',
        supported: true,
        sign: edSign,
        verify: edVerify,
        batchVerify9: edBatchVerify,
      });
    } else {
      await advance('Ed25519 (not supported)...');
      rows.push({
        id: 'ed25519-lobby',
        name: 'Ed25519 (Lobby envelope)',
        supported: false,
      });
      rows.push({
        id: 'ed25519',
        name: 'Ed25519 (raw Web Crypto)',
        supported: false,
      });
    }

    // 4. HMAC-SHA256 (Web Crypto symmetric MAC)
    await advance('HMAC-SHA256 (Web Crypto)...');
    const hmacKey = await subtle.generateKey(
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify']
    );
    const hmacSig = await subtle.sign('HMAC', hmacKey, rawBytes);
    const hmacSign = await measureAsync(
      () => subtle.sign('HMAC', hmacKey, rawBytes),
      preset.warmup,
      preset.iterations
    );
    const hmacVerify = await measureAsync(
      () => subtle.verify('HMAC', hmacKey, hmacSig, rawBytes),
      preset.warmup,
      preset.iterations
    );
    const hmacBatchVerify = await measureAsync(
      () =>
        Promise.all(
          Array.from({ length: BATCH_VERIFY_SIZE }, () =>
            subtle.verify('HMAC', hmacKey, hmacSig, rawBytes)
          )
        ),
      Math.max(10, Math.floor(preset.warmup / 3)),
      preset.batchIterations
    );
    rows.push({
      id: 'hmac-sha256',
      name: 'HMAC-SHA256 (Web Crypto)',
      supported: true,
      sign: hmacSign,
      verify: hmacVerify,
      batchVerify9: hmacBatchVerify,
    });

    // 5. Lobby canonicalize() + TextEncoder only (sync JS cost)
    await advance('Lobby canonicalize()...');
    const canonMetrics = measureSync(
      () => textEncoder.encode(lobby.canonicalize(payload)),
      preset.warmup,
      preset.iterations
    );
    rows.push({
      id: 'canonicalize',
      name: 'canonicalize() + UTF-8 encode',
      supported: true,
      sign: canonMetrics,
      verify: canonMetrics,
      batchVerify9: {
        avgUs: canonMetrics.avgUs * BATCH_VERIFY_SIZE,
        p95Us: canonMetrics.p95Us * BATCH_VERIFY_SIZE,
      },
    });

    // 6. Unsigned JSON stringify / parse (pure serialization baseline)
    await advance('Unsigned JSON...');
    const jsonStringify = measureSync(
      () => JSON.stringify(payload),
      preset.warmup,
      preset.iterations
    );
    const jsonParse = measureSync(
      () => JSON.parse(jsonStr),
      preset.warmup,
      preset.iterations
    );
    rows.push({
      id: 'unsigned-json',
      name: 'Unsigned JSON (stringify / parse)',
      supported: true,
      sign: jsonStringify,
      verify: jsonParse,
      batchVerify9: {
        avgUs: jsonParse.avgUs * BATCH_VERIFY_SIZE,
        p95Us: jsonParse.p95Us * BATCH_VERIFY_SIZE,
      },
    });

    return rows;
  }

  function fmtUs(us) {
    if (!Number.isFinite(us)) return '—';
    if (us >= 1000) return `${(us / 1000).toFixed(2)} ms`;
    if (us >= 100) return `${us.toFixed(0)} µs`;
    return `${us.toFixed(1)} µs`;
  }

  function fmtOps(ops) {
    if (!Number.isFinite(ops) || ops <= 0) return '—';
    if (ops >= 100000) return `${(ops / 1000).toFixed(0)}k/s`;
    if (ops >= 10000) return `${(ops / 1000).toFixed(1)}k/s`;
    return `${Math.round(ops).toLocaleString()}/s`;
  }

  function budgetBadgeClass(pct) {
    if (pct < 10) return 'good';
    if (pct < 30) return 'warn';
    return 'bad';
  }

  function renderOpsTable(tableEl, rows) {
    const thead = `
      <thead>
        <tr>
          <th>Method</th>
          <th>Sign avg</th>
          <th>Sign p95</th>
          <th>Sign ops/s</th>
          <th>Verify avg</th>
          <th>Verify p95</th>
          <th>Verify ops/s</th>
          <th>Batch Verify ×${BATCH_VERIFY_SIZE} avg</th>
        </tr>
      </thead>
    `;
    const bodyRows = rows
      .map((r) => {
        if (!r.supported) {
          return `
            <tr>
              <td>${r.name}</td>
              <td colspan="7" style="text-align:center"><span class="badge na">Not supported in this browser</span></td>
            </tr>
          `;
        }
        return `
          <tr>
            <td>${r.name}</td>
            <td class="mono">${fmtUs(r.sign.avgUs)}</td>
            <td class="mono">${fmtUs(r.sign.p95Us)}</td>
            <td class="mono">${fmtOps(r.sign.opsPerSec)}</td>
            <td class="mono">${fmtUs(r.verify.avgUs)}</td>
            <td class="mono">${fmtUs(r.verify.p95Us)}</td>
            <td class="mono">${fmtOps(r.verify.opsPerSec)}</td>
            <td class="mono">${fmtUs(r.batchVerify9.avgUs)}</td>
          </tr>
        `;
      })
      .join('');
    tableEl.innerHTML = thead + `<tbody>${bodyRows}</tbody>`;
  }

  function renderBudgetTable(tableEl, smallRows) {
    const cryptoRows = smallRows.filter(
      (r) => r.id !== 'canonicalize'
    );
    const headerCols = PEER_COUNTS.map(
      (n) => `<th>${n} peers<br><span style="font-weight:400">(1 sign + ${n - 1} verify)</span></th>`
    ).join('');
    const thead = `
      <thead>
        <tr>
          <th>Method</th>
          ${headerCols}
          <th>10 peers batched<br><span style="font-weight:400">(1 sign + Promise.all×9)</span></th>
        </tr>
      </thead>
    `;
    const bodyRows = cryptoRows
      .map((r) => {
        if (!r.supported) {
          return `
            <tr>
              <td>${r.name}</td>
              <td colspan="${PEER_COUNTS.length + 1}" style="text-align:center">
                <span class="badge na">Not supported</span>
              </td>
            </tr>
          `;
        }
        const cells = PEER_COUNTS.map((n) => {
          const totalMs = (r.sign.avgUs + (n - 1) * r.verify.avgUs) / 1000;
          const pct = (totalMs / FRAME_BUDGET_MS) * 100;
          return `<td><span class="badge ${budgetBadgeClass(pct)}">${totalMs.toFixed(2)} ms (${pct.toFixed(1)}%)</span></td>`;
        }).join('');
        const batchMs = (r.sign.avgUs + r.batchVerify9.avgUs) / 1000;
        const batchPct = (batchMs / FRAME_BUDGET_MS) * 100;
        return `
          <tr>
            <td>${r.name}</td>
            ${cells}
            <td><span class="badge ${budgetBadgeClass(batchPct)}">${batchMs.toFixed(2)} ms (${batchPct.toFixed(1)}%)</span></td>
          </tr>
        `;
      })
      .join('');
    tableEl.innerHTML = thead + `<tbody>${bodyRows}</tbody>`;
  }

  function buildMarkdownReport(env, presetName, smallRows, mediumRows) {
    const lines = [];
    lines.push('### Lobby Crypto Benchmark Report');
    lines.push(`- **Timestamp:** ${new Date().toISOString()}`);
    lines.push(`- **Platform:** ${env.platform} (mobile: ${env.mobile})`);
    lines.push(`- **Browser / UA:** ${env.brands !== 'n/a' ? `${env.brands} — ` : ''}${env.userAgent}`);
    lines.push(`- **CPU / Memory:** ${env.cores} logical cores, RAM ${env.memoryGb}`);
    lines.push(`- **Preset:** ${presetName} (Small ${env.smallBytes} B, Medium ${env.mediumBytes} B)`);
    lines.push('');

    const appendOps = (title, rows) => {
      lines.push(`#### ${title}`);
      lines.push('| Method | Sign avg | Sign p95 | Verify avg | Verify p95 | Batch Verify ×9 |');
      lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
      for (const r of rows) {
        if (!r.supported) {
          lines.push(`| ${r.name} | n/a | n/a | n/a | n/a | n/a |`);
        } else {
          lines.push(
            `| ${r.name} | ${fmtUs(r.sign.avgUs)} | ${fmtUs(r.sign.p95Us)} | ${fmtUs(r.verify.avgUs)} | ${fmtUs(r.verify.p95Us)} | ${fmtUs(r.batchVerify9.avgUs)} |`
          );
        }
      }
      lines.push('');
    };

    appendOps(`Small Payload (${env.smallBytes} B)`, smallRows);
    appendOps(`Medium Payload (${env.mediumBytes} B)`, mediumRows);

    lines.push('#### 60 Hz Frame Budget (16.67 ms/frame, Small Payload)');
    lines.push('| Method | 2 peers | 4 peers | 8 peers | 10 peers (seq) | 10 peers (batched) |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const r of smallRows.filter((x) => x.id !== 'canonicalize')) {
      if (!r.supported) {
        lines.push(`| ${r.name} | n/a | n/a | n/a | n/a | n/a |`);
        continue;
      }
      const cols = PEER_COUNTS.map((n) => {
        const ms = (r.sign.avgUs + (n - 1) * r.verify.avgUs) / 1000;
        const pct = (ms / FRAME_BUDGET_MS) * 100;
        return `${ms.toFixed(2)} ms (${pct.toFixed(1)}%)`;
      });
      const bMs = (r.sign.avgUs + r.batchVerify9.avgUs) / 1000;
      const bPct = (bMs / FRAME_BUDGET_MS) * 100;
      lines.push(
        `| ${r.name} | ${cols.join(' | ')} | ${bMs.toFixed(2)} ms (${bPct.toFixed(1)}%) |`
      );
    }
    return lines.join('\n');
  }

  const initialEnv = getEnvInfo();
  renderEnvInfo(initialEnv);

  btnRun.addEventListener('click', async () => {
    errorBox.classList.add('hidden');
    errorBox.textContent = '';
    copyFeedback.textContent = '';
    btnRun.disabled = true;
    btnCopyMd.disabled = true;
    elapsedText.textContent = '';

    const startedAt = performance.now();
    try {
      if (!window.crypto || !window.crypto.subtle) {
        throw new Error(
          'Web Crypto SubtleCrypto is unavailable (HTTPS or localhost is required).'
        );
      }
      if (typeof window.lobby === 'undefined' || !window.lobby.signEnvelope) {
        throw new Error('Failed to load lobby.min.js SDK helpers.');
      }
      const presetName = presetSelect.value;
      const preset = PRESETS[presetName] || PRESETS.standard;

      setProgress(0.02, 'Warming up Web Crypto...');
      await yieldFrame();

      const smallRows = await benchmarkPayload(
        'Small (~100 B)',
        SMALL_PAYLOAD,
        preset,
        0.02,
        0.48
      );
      const mediumRows = await benchmarkPayload(
        'Medium (~1 KB)',
        MEDIUM_PAYLOAD,
        preset,
        0.5,
        0.48
      );

      renderOpsTable(tableSmall, smallRows);
      renderOpsTable(tableMedium, mediumRows);
      renderBudgetTable(tableBudget, smallRows);

      const env = getEnvInfo();
      renderEnvInfo(env);
      lastMarkdownReport = buildMarkdownReport(
        env,
        presetName,
        smallRows,
        mediumRows
      );
      markdownOutput.textContent = lastMarkdownReport;
      resultsSection.classList.remove('hidden');
      btnCopyMd.disabled = false;

      const totalSec = ((performance.now() - startedAt) / 1000).toFixed(1);
      setProgress(1, 'Benchmark complete.');
      elapsedText.textContent = `Finished in ${totalSec}s`;
    } catch (err) {
      setProgress(0, 'Benchmark failed.');
      errorBox.textContent =
        err instanceof Error ? err.message : String(err);
      errorBox.classList.remove('hidden');
    } finally {
      btnRun.disabled = false;
    }
  });

  btnCopyMd.addEventListener('click', async () => {
    if (!lastMarkdownReport) return;
    try {
      await navigator.clipboard.writeText(lastMarkdownReport);
      copyFeedback.textContent = 'Copied!';
      setTimeout(() => {
        copyFeedback.textContent = '';
      }, 2500);
    } catch {
      // Fallback: select pre text
      const range = document.createRange();
      range.selectNodeContents(markdownOutput);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      copyFeedback.textContent = 'Selected report — press Ctrl/Cmd+C';
    }
  });
})();
