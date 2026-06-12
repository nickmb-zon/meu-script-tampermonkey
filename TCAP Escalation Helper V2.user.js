// ==UserScript==
// @name         TCAP Escalation Helper V2
// @updateURL    https://raw.githubusercontent.com/nickmb-zon/meu-script-tampermonkey/refs/heads/main/TCAP%20Escalation%20Helper%20V2-0.11.1.user(1).js
// @downloadURL  https://raw.githubusercontent.com/nickmb-zon/meu-script-tampermonkey/refs/heads/main/TCAP%20Escalation%20Helper%20V2-0.11.1.user(1).js
// @grant        none
// @namespace    central-flow.amazon.tcap
// @version      0.11.1
// @description  Aplica a matriz de decisão do SOP TCAP Escalation com coleta automática do RODEO via /ItemListCSV. Inspirado no prodeo.user.js.
// @author       Central Flow BR
// @updateURL     https://tamarin.aces.amazon.dev/scripts/tcap-escalation-helper/install.user.js
// @downloadURL   https://tamarin.aces.amazon.dev/scripts/tcap-escalation-helper/install.user.js
// @homepageURL  https://tamarin.harmony.a2z.com/script/tcap-escalation-helper
// @supportURL   https://tamarin.harmony.a2z.com/script/tcap-escalation-helper
// @match        https://rodeo-iad.amazon.com/*
// @match        https://rodeo-dub.amazon.com/*
// @match        https://rodeo-nrt.amazon.com/*
// @match        https://atrops-web-na.amazon.com/*
// @match        https://atrops-web-eu.amazon.com/*
// @match        https://natcap.global-transportation-services.a2z.com/*
// @match        https://*.tcap.global-transportation-services.a2z.com/*
// @match        https://w.amazon.com/bin/view/UFO/Dashboards/FEXGambler*
// @match        https://*.qubit.amazon.dev/*
// @match        https://ledger.qubit.amazon.dev/*
// @match        https://*.qubit.a2z.com/*
// @match        https://ledger-na.qubit.a2z.com/*
// @match        https://ledger-eu.qubit.a2z.com/*
// @match        https://observe.aka.amazon.com/*
// @connect      rodeo-iad.amazon.com
// @connect      rodeo-dub.amazon.com
// @connect      rodeo-nrt.amazon.com
// @connect      atrops-web-na.amazon.com
// @connect      atrops-web-eu.amazon.com
// @connect      natcap.global-transportation-services.a2z.com
// @connect      tcap.global-transportation-services.a2z.com
// @connect      na.tcap.global-transportation-services.a2z.com
// @connect      eu.tcap.global-transportation-services.a2z.com
// @connect      qubit.amazon.dev
// @connect      qubit.a2z.com
// @connect      ledger-na.qubit.a2z.com
// @connect      ledger-eu.qubit.a2z.com
// @connect      observe.aka.amazon.com
// @connect      midway-auth.amazon.com
// @connect      hooks.slack.com
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_setClipboard
// @grant        GM_openInTab
// @require      https://cdnjs.cloudflare.com/ajax/libs/pako/2.1.0/pako.min.js
// @run-at       document-idle
// @noframes
// ==/UserScript==

/* eslint-disable no-undef */
(function () {
    'use strict';

    // ─────────────────────────────────────────────────────────────────────
    // 1. CONSTANTES — fiéis ao SOP TCAP Escalation v2.0 (Maio 2026)
    // ─────────────────────────────────────────────────────────────────────
    // Versão do helper — usada como marcador no callout do Slack para diferenciar
    // mensagens emitidas por versões diferentes (item 1 das aws-cloud-lessons:
    // "validar fonte" — sem marcador, suspeitas futuras exigem auditoria completa).
    const HELPER_VERSION = '0.11.1';

    const SOP = {
        TOTAL_BL_THRESHOLD: 0.35,    // Critério 1
        TEMPO_HABIL_HORAS:  2,        // Critério 4
    };

    // FC config: BL Target (Gambler) e região do RODEO. Edite conforme sua malha.
    // Se BL Target ficar null, o widget pede manualmente.
    const FC_CONFIG = {
        // FC      Region    BL Target (Gambler)
        'GRU5':  { region: 'iad', blTarget: null },
        'GRU9':  { region: 'iad', blTarget: null },
        'CNF1':  { region: 'iad', blTarget: null },
        'CNF2':  { region: 'iad', blTarget: null },
        'CNF5':  { region: 'iad', blTarget: null },
        'GIG1':  { region: 'iad', blTarget: null },
        'GIG2':  { region: 'iad', blTarget: null },
        'CWB1':  { region: 'iad', blTarget: null },
        'POA1':  { region: 'iad', blTarget: null },
        'XBS1':  { region: 'iad', blTarget: null },
        'REC1':  { region: 'iad', blTarget: null },
        'REC3':  { region: 'iad', blTarget: null },
        'SSA5':  { region: 'iad', blTarget: null },
        'FOR2':  { region: 'iad', blTarget: null },
        'FOR3':  { region: 'iad', blTarget: null },
        'XCV9':  { region: 'iad', blTarget: null },
    };

    const DEFAULT_REGION = 'iad'; // BR opera em NA (iad), confirmar conforme SOP link rodeo-iad.amazon.com/GRU5/ExSD

    // Slack webhook (opcional). Lido de GM_setValue('tcap_slack_webhook_url', '...')
    // por usuário — fica fora do código fonte para não vazar se o script for
    // compartilhado em Quip/Wiki/Code Review. Validação: precisa começar com
    // hooks.slack.com pra evitar SSRF acidental se alguém colar URL errada.
    function getSlackWebhookUrl() {
        try {
            const url = GM_getValue('tcap_slack_webhook_url', '');
            if (typeof url !== 'string' || !url) return '';
            if (!/^https:\/\/hooks\.slack\.com\//.test(url)) {
                console.warn('[TCAP] tcap_slack_webhook_url ignorado: deve começar com https://hooks.slack.com/');
                return '';
            }
            return url;
        } catch { return ''; }
    }

    const STATE_KEY  = 'tcap_state_v2';
    const STATE_TTL_MS = 2 * 60 * 60 * 1000; // 2h — depois disso, dados ficam stale

    // Buckets do RODEO — DESCOBERTA OPERACIONAL (validado em GRU5, mai/2026):
    //
    // O texto do SOP TCAP Escalation v2.0 cita literal "ReadyToPickNonPickable /
    // PickingNotYetPickedNonPickable", MAS na prática esses buckets vêm vazios no
    // RODEO BR. O volume TCAP real está em HardCapped — confirmado por experimento
    // STRICT vs EXPANDED em GRU5 (3462 unidades em HardCapped, 0 em NonPickable).
    //
    // Isso bate com:
    //   - LEDGER metric: TcapUnits = ReadyToPickHardCapped + PickingNotYetPickedHardCapped
    //   - APSS docs: CapacityNotAvailable é o reasonCode default para hard-capped ship methods
    //
    // Conclusão: o SOP usa "NonPickable" como apelido humano para o conceito que o RODEO
    // expõe como HardCapped. Default técnico = EXPANDED (4 buckets). Modo STRICT mantido
    // para auditoria de conformidade literal com o SOP (Shift+click no botão).
    const TCAP_WORKPOOLS_STRICT = [
        // Fiéis ao texto literal do SOP — uso diagnóstico apenas
        'ReadyToPickNonPickable',
        'PickingNotYetPickedNonPickable',
    ];
    const TCAP_WORKPOOLS_EXPANDED = [
        ...TCAP_WORKPOOLS_STRICT,
        // Onde o volume TCAP do BR realmente está
        'ReadyToPickHardCapped',
        'PickingNotYetPickedHardCapped',
    ];

    // Gambler / CloudWatch — descoberto via URL do observe.aka compartilhada pelo usuário.
    // O dashboard do Gambler é construído em observe.aka.amazon.com com 6 métricas CloudWatch.
    // A que importa pra nós é TargetBacklogLevel (renderizada como "[last: X.XX] TargetBacklogLevel").
    // Trocando o Node=GRU9 por outro FC, o mesmo gráfico vale para qualquer FC.
    const GAMBLER_CW_TEMPLATE = 'https://observe.aka.amazon.com/?accountId=235593585782#metricsV2?region=us-east-1&graph=~(metrics~(~(~(expression~\'MAX*28*5bm1*2cm5*5d*29~label~\'*5blast*20!*7bLAST*7d*5d*20ShipmentsInGambler~id~\'e1~yAxis~\'left))~(~(expression~\'MAX*28*5bm2*2cm6*5d*29~label~\'*5blast*20!*7bLAST*7d*5d*20UnitsInGambler~id~\'e2~yAxis~\'left))~(~\'gamblerstorageservice~\'ShipmentsInGambler~\'Program~\'Gambler~\'Node~\'__FC__~\'Operation~\'GetShipments~(accountId~\'235593585782~label~\'*5blast*3a*20!*7bLAST*7d*5d*20ShipmentsInGambler~id~\'m1~visible~false))~(~\'.~\'UnitsInGambler~\'.~\'.~\'.~\'.~\'.~\'.~(accountId~\'235593585782~label~\'*5blast*3a*20!*7bLAST*7d*5d*20UnitsInGambler~id~\'m2~visible~false))~(~\'GamblerReleaser~\'pickableBacklog~\'Node~\'__FC__~\'METHOD~\'GetBacklogInformation~(accountId~\'235593585782~label~\'*5blast*3a*20!*7bLAST*7d*5d*20CurrentPickableBacklogLevel~yAxis~\'right~id~\'m3~color~\'*232ca02c))~(~\'.~\'TargetBacklogLevel~\'.~\'.~\'.~\'.~(accountId~\'235593585782~label~\'*5blast*3a*20!*7bLAST*7d*5d*20TargetBacklogLevel~yAxis~\'right~id~\'m4~color~\'*23d62728))~(~\'GamblerPrioritizer~\'TotalShipmentsInGambler~\'.~\'.~\'.~\'GetAllShipments~(visible~false~id~\'m5))~(~\'.~\'TotalUnitsInGambler~\'.~\'.~\'.~\'.~(visible~false~id~\'m6)))~view~\'timeSeries~title~\'__FC__*20Shipments*2fUnits*20in*20Gambler~stacked~false~region~\'us-east-1~stat~\'Maximum~period~300~yAxis~(right~(showUnits~false~label~\'Backlog)~left~(showUnits~true))~start~\'-PT24H~end~\'P0D~width~800~height~300)';

    const GAMBLER_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h
    const GAMBLER_FETCH_TIMEOUT_MS = 60 * 1000;        // espera até 60s o gráfico renderizar
    const GAMBLER_CACHE_KEY = 'tcap_gambler_targets_v1';

    // LEDGER — ledger-na.qubit.a2z.com (URL real, com country=BR pré-filtrado)
    // BL real flutua ao longo do dia, então cache é bem curto (5min).
    // Métricas alvo (conforme wiki Ledger Metrics):
    //   - "Days Of Backlog w/ Total Gambler Holds Units (IPT 3-day)" → IPTDaysOfBacklogWithGamblerHolds → Total BL
    //   - "Pickable Backlog without FRACS" → UncappedWdBacklog → Pickable BL
    const LEDGER_URL = 'https://ledger-na.qubit.a2z.com/load-balancer-latest-metrics'
        + '?country=BR'
        + '&columnsToHide=OmegaPaused,OmegaUnpaused,OmegaCurrent,OmegaLastUpdatedUtc,F2PCurrentAssignmentsPercentage,F2PForecastedTargetsPercentage,F2PTargetCost,F2POffsetCost,F2PCurrency,F2PLastUpdatedUtc'
        + '&snapshotDate=Today'
        + '&snapshotTime=Now';
    const LEDGER_CACHE_TTL_MS = 5 * 60 * 1000;
    const LEDGER_FETCH_TIMEOUT_MS = 90 * 1000;
    const LEDGER_CACHE_KEY = 'tcap_ledger_v1';

    // TCAP DASHBOARD — na.tcap.global-transportation-services.a2z.com
    // SPA do APSS Snapshots. Validado em GRU5 (mai/2026): tela traz 2 tabelas relevantes:
    //   1) Linha do FC com colunas "Available Pickable Units", "TCAP Units", "% TCAP Units",
    //      "Trans. Capacity TCAP Units", "% Trans. Capacity TCAP Units", "Days of Workable Backlog",
    //      "Hours of Available Pickable Units", "Units to be Released: Next 2 hours" (← Vol 2h),
    //      "Units to be Released: Next 5 hours", "Units to be Released: Next 12 hours",
    //      "Units to be Released: Next..."
    //   2) Sub-tabela "TCAP Root Cause" abaixo da expansão do FC:
    //      CapacityNotAvailable / DeliversOnAddressClosureDate / MissesDeliveryPromise /
    //      Other / UnableToFindAnyMethods + "Number of Units"
    //      O TOP root cause (maior contagem) responde direto o critério 5 da matriz.
    // Cache 5min porque o snapshot atualiza a cada 5min (APSS docs).
    const TCAP_DASHBOARD_URL = 'https://na.tcap.global-transportation-services.a2z.com/#/';
    const TCAP_DASHBOARD_CACHE_TTL_MS = 5 * 60 * 1000;
    const TCAP_DASHBOARD_CACHE_KEY = 'tcap_dashboard_v1';

    // ATROPS — atrops-web-na.amazon.com / atrops-web-eu.amazon.com
    // Endpoint REAL descoberto via source code de ATROPSWebsiteContent (mainline):
    //   GET /shipment_constraint_analysis/download_constrained_shipment_csv?warehousename={FC}
    // Retorna CSV gzipado ({FC}.csv.gz) com colunas:
    //   ShipmentId, ShipMethod, TransConstraintReasonCode, NextAvailableTime(America/Sao_Paulo), ...
    // Conforme SOP, NextAvailableTime é o "Release previsto" do template Caso 2.
    const ATROPS_BASE = {
        iad: 'https://atrops-web-na.amazon.com',
        dub: 'https://atrops-web-eu.amazon.com',
        nrt: 'https://atrops-web-fe.amazon.com',
    };
    const ATROPS_CACHE_TTL_MS = 5 * 60 * 1000; // 5min — alinhado com cadência dos snapshots
    const ATROPS_FETCH_TIMEOUT_MS = 60 * 1000;
    const ATROPS_CACHE_KEY = 'tcap_atrops_v1';

    // ─────────────────────────────────────────────────────────────────────
    // 2. COMMON FUNCTIONS — port simplificado do prodeo.user.js
    // ─────────────────────────────────────────────────────────────────────
    const CommonFunctions = {
        gmFetch: {
            midwayActive: false,

            addMidwayBanner() {
                if (document.querySelector('#tcap-midway-banner')) return;
                GM_addStyle('#tcap-midway-banner{position:fixed;top:0;left:0;right:0;width:100%;z-index:2147483646;font:600 18px/1.4 system-ui;text-align:center;background:#c0392b;color:#fff;padding:12px}');
                const b = document.createElement('div');
                b.id = 'tcap-midway-banner';
                b.innerHTML = '⚠️ Midway expirado. <a href="https://midway-auth.amazon.com/login" target="_blank" style="color:#fff;text-decoration:underline">Renove a sessão</a> e recarregue a página.';
                document.body.insertBefore(b, document.body.firstChild);
                GM_openInTab('https://midway-auth.amazon.com/login', { active: true });
            },

            processRes(response, resolve, reject) {
                if (response.responseText && response.responseText.includes('You should authenticate (may use mwinit)')) {
                    CommonFunctions.gmFetch.midwayActive = true;
                    CommonFunctions.gmFetch.addMidwayBanner();
                    return reject(new Error('midway-required'));
                }
                if (response.responseText && response.responseText.includes('<h1>Scan your badge to sign in</h1>')) {
                    CommonFunctions.gmFetch.midwayActive = true;
                    CommonFunctions.gmFetch.addMidwayBanner();
                    return reject(new Error('fcmenu-required'));
                }
                resolve(response);
            },

            // Timeout padrão — 30s. Sem isso, GM_xmlhttpRequest fica suspenso até
            // Tampermonkey decidir desistir (varia por versão e engine), travando
            // a UI do widget se RODEO/TCAP API estiver lenta. Override por chamador
            // não é necessário: todos os endpoints internos respondem em <10s típico.
            DEFAULT_TIMEOUT_MS: 30 * 1000,

            get(url, headers) {
                return new Promise((resolve, reject) => {
                    if (CommonFunctions.gmFetch.midwayActive) return reject(new Error('midway-required'));
                    GM_xmlhttpRequest({
                        method: 'GET',
                        url,
                        headers: headers || {},
                        nocache: true,
                        timeout: CommonFunctions.gmFetch.DEFAULT_TIMEOUT_MS,
                        onload:  res => CommonFunctions.gmFetch.processRes(res, resolve, reject),
                        onerror: reject,
                        ontimeout: () => reject(new Error(`timeout após ${CommonFunctions.gmFetch.DEFAULT_TIMEOUT_MS / 1000}s: ${url}`)),
                    });
                });
            },

            post(url, body, headers) {
                return new Promise((resolve, reject) => {
                    if (CommonFunctions.gmFetch.midwayActive) return reject(new Error('midway-required'));
                    GM_xmlhttpRequest({
                        method: 'POST',
                        url,
                        headers: headers || { 'Content-Type': 'application/json' },
                        data: body,
                        timeout: CommonFunctions.gmFetch.DEFAULT_TIMEOUT_MS,
                        onload:  res => CommonFunctions.gmFetch.processRes(res, resolve, reject),
                        onerror: reject,
                        ontimeout: () => reject(new Error(`timeout após ${CommonFunctions.gmFetch.DEFAULT_TIMEOUT_MS / 1000}s: ${url}`)),
                    });
                });
            },

            // Fetch binário (gzip, zip, etc) — retorna ArrayBuffer.
            // Timeout maior (60s) porque CSV ATROPS gzipado pode ser >10MB em FCs grandes.
            getBinary(url, headers) {
                const timeoutMs = ATROPS_FETCH_TIMEOUT_MS || 60 * 1000;
                return new Promise((resolve, reject) => {
                    if (CommonFunctions.gmFetch.midwayActive) return reject(new Error('midway-required'));
                    GM_xmlhttpRequest({
                        method: 'GET',
                        url,
                        headers: headers || {},
                        responseType: 'arraybuffer',
                        nocache: true,
                        timeout: timeoutMs,
                        onload: (res) => {
                            // Não tenta processRes (que olha responseText) em binary
                            if (res.status >= 400) {
                                return reject(new Error(`HTTP ${res.status}`));
                            }
                            resolve(res);
                        },
                        onerror: reject,
                        ontimeout: () => reject(new Error(`timeout após ${timeoutMs / 1000}s: ${url}`)),
                    });
                });
            },
        },

        // Retry com backoff — porte do padrão getJSData do prodeo
        async withRetry(name, fn, { maxAttempts = 6, baseDelayMs = 800 } = {}) {
            let delay = baseDelayMs;
            for (let i = 1; i <= maxAttempts; i++) {
                try {
                    const r = await fn();
                    if (r != null && r !== false) return r;
                } catch (e) {
                    if (e && e.message === 'midway-required') throw e; // sem ponto retry
                    console.warn(`[TCAP] ${name} tentativa ${i} falhou:`, e);
                }
                if (i < maxAttempts) await new Promise(r => setTimeout(r, delay));
                delay = Math.min(delay * 1.6, 8000);
            }
            throw new Error(`${name}: esgotaram-se as tentativas`);
        },

        // CSV parser do prodeo
        csvToArray(strData) {
            const objPattern = new RegExp(('(\\,|\\r?\\n|\\r|^)(?:"([^"]*(?:""[^"]*)*)"|([^"\\,\\r\\n]*))'), 'gi');
            const out = [[]];
            let m;
            while ((m = objPattern.exec(strData))) {
                const sep = m[1];
                let val;
                if (sep.length && sep !== ',') out.push([]);
                if (m[2]) val = m[2].replace(/""/g, '"');
                else val = m[3];
                out[out.length - 1].push(val);
            }
            out.pop();
            return out;
        },

        // CSV → array de objetos (pro nosso uso)
        csvToObjects(csvText) {
            const arr = CommonFunctions.csvToArray(csvText);
            if (arr.length < 2) return [];
            const headers = arr[0];
            return arr.slice(1).map(row => {
                const obj = {};
                headers.forEach((h, i) => obj[h] = row[i]);
                return obj;
            });
        },

        showToast(msg, color = '#232f3e') {
            if (!CommonFunctions._toastStyles) {
                GM_addStyle('.tcap-toast{position:fixed;left:50%;bottom:30px;transform:translateX(-50%);z-index:2147483646;background:#232f3e;color:#fff;padding:12px 22px;border-radius:25px;font:600 14px/1 system-ui;box-shadow:0 4px 14px rgba(0,0,0,.3);animation:tcapFade .3s ease-in,tcapFade .3s 2.7s ease-out reverse}@keyframes tcapFade{from{opacity:0;transform:translate(-50%,20px)}to{opacity:1;transform:translate(-50%,0)}}');
                CommonFunctions._toastStyles = true;
            }
            const t = document.createElement('div');
            t.className = 'tcap-toast';
            t.style.background = color;
            t.textContent = msg;
            document.body.appendChild(t);
            setTimeout(() => t.remove(), 3200);
        },

        groupBy(arr, key) {
            return arr.reduce((acc, x) => {
                const k = typeof key === 'function' ? key(x) : x[key];
                (acc[k] = acc[k] || []).push(x);
                return acc;
            }, {});
        },

        sumByKey(arr, sumKey, groupKey) {
            const g = CommonFunctions.groupBy(arr, groupKey);
            const out = {};
            for (const k in g) out[k] = g[k].reduce((s, x) => s + (parseInt(x[sumKey], 10) || 0), 0);
            return out;
        },

        epochToDate(ms) { return new Date(parseInt(ms, 10)); },

        // Descomprime ArrayBuffer gzip → string usando pako (carregado via @require).
        // Pako é JS puro, não depende de Web Streams API.
        // ATENÇÃO: Tampermonkey pode injetar @require em escopo separado — testamos
        // múltiplos escopos (pako global, unsafeWindow.pako, window.pako).
        async gunzipToString(arrayBuffer, logFn) {
            const log = logFn || (() => {});

            // Diagnóstico do que veio
            log(`gunzip input type: ${arrayBuffer?.constructor?.name}`);
            log(`gunzip input byteLength: ${arrayBuffer?.byteLength}`);
            log(`gunzip input length (if array): ${arrayBuffer?.length}`);

            // Normalização robusta — cobrir wrapper proprietário do GM_xmlhttpRequest
            let u8;
            if (arrayBuffer instanceof Uint8Array) {
                u8 = arrayBuffer;
            } else if (arrayBuffer instanceof ArrayBuffer) {
                u8 = new Uint8Array(arrayBuffer);
            } else if (arrayBuffer && typeof arrayBuffer.byteLength === 'number') {
                // Wrapper Tampermonkey — tenta extrair via ArrayBuffer.isView
                if (ArrayBuffer.isView(arrayBuffer)) {
                    u8 = new Uint8Array(arrayBuffer.buffer, arrayBuffer.byteOffset, arrayBuffer.byteLength);
                } else {
                    u8 = new Uint8Array(arrayBuffer);
                }
            } else {
                throw new Error(`gunzip: input não é ArrayBuffer nem Uint8Array (tipo: ${typeof arrayBuffer})`);
            }
            log(`u8 normalizado: length=${u8.length}, first 8 bytes=${Array.from(u8.slice(0, 8)).map(b => b.toString(16).padStart(2, '0')).join(' ')}, last 8 bytes=${Array.from(u8.slice(-8)).map(b => b.toString(16).padStart(2, '0')).join(' ')}`);

            // Tenta achar pako em múltiplos escopos
            let pakoLib = null;
            try { if (typeof pako !== 'undefined' && pako.ungzip) pakoLib = pako; } catch {}
            if (!pakoLib && typeof window !== 'undefined') {
                try { if (window.pako && window.pako.ungzip) pakoLib = window.pako; } catch {}
            }
            if (!pakoLib && typeof unsafeWindow !== 'undefined') {
                try { if (unsafeWindow.pako && unsafeWindow.pako.ungzip) pakoLib = unsafeWindow.pako; } catch {}
            }
            log(`pako found: ${!!pakoLib}`);

            if (pakoLib) {
                // Tenta múltiplas funções do pako pra descobrir qual funciona com esse formato
                // ungzip: gzip wrapper (RFC 1952 — magic 1F 8B + footer CRC32)
                // inflate: zlib wrapper (RFC 1950 — header 78 9C ou similar)
                // inflateRaw: deflate cru (RFC 1951 — sem header nem footer)
                const attempts = [
                    { name: 'ungzip',       fn: () => pakoLib.ungzip(u8, { to: 'string' }) },
                    { name: 'inflate',      fn: () => pakoLib.inflate(u8, { to: 'string' }) },
                    // Se o gzip tiver multi-member, ungzip às vezes não cobre. Tenta sem windowBits forçado.
                    { name: 'ungzip-raw',   fn: () => {
                        const out = pakoLib.ungzip(u8);
                        return new TextDecoder('utf-8', { fatal: false }).decode(out);
                    }},
                    // inflateRaw: pula o header gzip manualmente (skip 10 bytes do header padrão)
                    // Header gzip: 1F 8B 08 FLG MTIME(4) XFL OS = 10 bytes mínimo
                    { name: 'inflateRaw-skip10', fn: () => {
                        const skipped = u8.subarray(10);
                        return pakoLib.inflateRaw(skipped, { to: 'string' });
                    }},
                ];

                let lastErr = null;
                for (const { name, fn } of attempts) {
                    try {
                        const result = fn();
                        if (result && result.length > 0) {
                            log(`✅ pako.${name} OK: ${result.length} chars`);
                            return result;
                        }
                        log(`pako.${name} retornou vazio`);
                    } catch (e) {
                        lastErr = e;
                        log(`pako.${name} falhou: ${String(e).slice(0, 120)}`);
                    }
                }
                throw new Error(`pako: todas as tentativas falharam. Último erro: ${lastErr?.message || lastErr}`);
            }

            // Fallback: DecompressionStream nativo (provavelmente vai falhar por CSP)
            log('pako não disponível, tentando DecompressionStream (pode falhar por CSP)...');
            if (typeof DecompressionStream === 'undefined') {
                throw new Error('pako não carregou via @require E DecompressionStream não suportado.');
            }
            const blob = new Blob([u8]);
            const stream = blob.stream().pipeThrough(new DecompressionStream('gzip'));
            return await new Response(stream).text();
        },

        // Detecta se ArrayBuffer começa com gzip magic bytes (1F 8B)
        isGzipBuffer(arrayBuffer) {
            if (!arrayBuffer || arrayBuffer.byteLength < 2) return false;
            const view = new Uint8Array(arrayBuffer, 0, 2);
            return view[0] === 0x1f && view[1] === 0x8b;
        },

        // Decodifica ArrayBuffer como texto UTF-8 (fallback quando gzip já descompactado pelo browser)
        arrayBufferToString(arrayBuffer) {
            return new TextDecoder('utf-8').decode(arrayBuffer);
        },
    };

    // ─────────────────────────────────────────────────────────────────────
    // 3. STATE PERSISTENCE
    // ─────────────────────────────────────────────────────────────────────
    function blankState() {
        return {
            fc: '',
            // Critérios da matriz
            totalBL: null,            // 1 — LEDGER
            pickableBL: null,         // 2a — LEDGER
            blTarget: null,           // 2b — Gambler/config
            volume2hReleasable: null, // 3 — TCAP Dashboard (em unidades)
            constrainedUnits: null,   // 3 — RODEO/ATROPS (volume preso TCAP, em unidades)
            tempoAteCPTMin: null,     // 4 — RODEO (CPT mais próximo no bucket TCAP)
            reasonCode: null,         // 5 — ATROPS
            // Dados extras do template
            shipMethod: '',
            volumeShipMethod: null,
            sortCode: '',
            volumeSortCode: null,
            cptAtRisk: '',
            volumeCPT: null,          // SOP Caso 2 — total preso no CPT at Risk
            releasePrevisto: '',
            aliasResponsavel: '',
            // Diagnóstico de coleta
            sortCodeAvailable: null,
            groupingFieldName: null,
            lastCollect: null,
            updatedAt: 0,
        };
    }

    function loadState() {
        try {
            const raw = GM_getValue(STATE_KEY, null);
            if (!raw) return blankState();
            const s = JSON.parse(raw);
            if (Date.now() - (s.updatedAt || 0) > STATE_TTL_MS) return blankState();
            return s;
        } catch { return blankState(); }
    }

    function saveState(s) {
        s.updatedAt = Date.now();
        GM_setValue(STATE_KEY, JSON.stringify(s));
    }

    // mergeState — relê do storage e mescla apenas as chaves do `patch`.
    // Necessário pra coletas concorrentes não pisarem na coleta da outra:
    // se RODEO termina depois de Ledger, um saveState(s) com snapshot velho
    // do RODEO sobrescreveria os campos populados pelo Ledger.
    // Helper retorna o estado mesclado para uso imediato (UI hydrate).
    function mergeState(patch) {
        const fresh = loadState();
        Object.assign(fresh, patch || {});
        saveState(fresh);
        return fresh;
    }

    // ─────────────────────────────────────────────────────────────────────
    // 4. COLLECTORS — fetch autenticado por Midway via GM_xmlhttpRequest
    // ─────────────────────────────────────────────────────────────────────
    const Collectors = {
        // ✅ RODEO — endpoint provado (linha 868 do prodeo.user.js)
        // Retorna CSV com shipments TCAP-constrained: ship method, sort code, CPT, units.
        // Default: EXPANDED (4 buckets — onde o volume TCAP do BR realmente está).
        // Opção { strict: true } → só os 2 buckets do texto literal do SOP. Diagnóstico apenas.
        async rodeo(fc, { strict = false } = {}) {
    const cfg = FC_CONFIG[fc] || { region: DEFAULT_REGION };
    const region = cfg.region;

    const now = Date.now();
    const startMs = now - (2 * 24 * 3600 * 1000);
    const endMs   = now + (24 * 3600 * 1000);

    const extraColumns = ['SORT_CODE', 'LAST_EXSD', 'OUTER_SCANNABLE_ID', 'FAST_TRACK'];
    const colsParam = extraColumns.map(c => `enabledColumns=${c}`).join('&');

    const workpools = strict ? TCAP_WORKPOOLS_STRICT : TCAP_WORKPOOLS_EXPANDED;
    const wp = workpools.join(',');
    const url = `https://rodeo-${region}.amazon.com/${fc}/ItemListCSV`
        + `?${colsParam}`
        + `&_enabledColumns=on`
        + `&WorkPool=${encodeURIComponent(wp)}`
        + `&Fracs=NON_FRACS`
        + `&shipmentType=CUSTOMER_SHIPMENTS`
        + `&ExSDRange.RangeStartMillis=${startMs}`
        + `&ExSDRange.RangeEndMillis=${endMs}`;

    const res = await CommonFunctions.withRetry('RODEO ItemListCSV', () =>
        CommonFunctions.gmFetch.get(url));

    const rows = CommonFunctions.csvToObjects(res.responseText);
    if (rows.length === 0) {
        return {
            totalConstrainedUnits: 0,
            byShipMethod: {},
            bySortCode: {},
            sortCodesWithCPTs: [],
            earliestCPT: null,
            raw: [],
            queriedWorkpools: workpools,
            strict,
            debug: { headers: [], detectedColumns: {}, sampleRows: [], url },
        };
    }

    const findCol = (...candidates) => {
        const headers = Object.keys(rows[0]);
        for (const c of candidates) {
            const m = headers.find(h => h && h.toLowerCase().replace(/\s+/g, '') === c.toLowerCase().replace(/\s+/g, ''));
            if (m) return m;
        }
        return null;
    };

    const colQty       = findCol('Quantity', 'Units', 'Qty');
    const colShipMet   = findCol('Ship Method', 'ShipMethod', 'shipMethod');
    const colSortCode  = findCol('Sort Code', 'SortCode', 'sortCode', 'SORT_CODE',
                                 'Destination Sort Code', 'DestinationSortCode',
                                 'Sort Lane', 'SortLane', 'Lane',
                                 'Destination', 'destinationSortCode',
                                 'Sort', 'destSortCode');
    const colExSD      = findCol('Expected Ship Date', 'ExpectedShipDate',
                                 'ExSD', 'CPT', 'expectedShipDate');
    const colWorkpool  = findCol('Work Pool', 'Workpool', 'workPool');
    const colProcessPath = findCol('Process Path', 'ProcessPath', 'processPath');

    const groupingForCaso2 = colSortCode || colProcessPath;
    const groupingFieldName = colSortCode
        ? 'sort code'
        : (colProcessPath ? 'process path (fallback)' : 'ship method (fallback)');

    let total = 0;
    let earliestCPT = null;
    const byShipMethod = {};
    const bySortCode = {};
    const byGrouping = {};
    const byCPT = {};
    const cptKeyToDate = {};

    // NOVO: Árvore hierárquica SM → SC → CPT
    const smTree = {};

    for (const r of rows) {
        const q = parseInt(r[colQty], 10) || 0;
        if (!q) continue;
        total += q;

        const sm = colShipMet ? (r[colShipMet] || 'UNKNOWN') : 'UNKNOWN';
        byShipMethod[sm] = (byShipMethod[sm] || 0) + q;

        if (colSortCode) {
            const sc = r[colSortCode] || 'UNKNOWN';
            bySortCode[sc] = (bySortCode[sc] || 0) + q;
        }

        const gKey = groupingForCaso2 ? (r[groupingForCaso2] || 'UNKNOWN') : sm;
        byGrouping[gKey] = (byGrouping[gKey] || 0) + q;

        if (colExSD && r[colExSD]) {
            const cpt = new Date(r[colExSD]);
            if (!isNaN(cpt) && cpt.getTime() > Date.now()) {
                if (!earliestCPT || cpt < earliestCPT) earliestCPT = cpt;
                const cptKey = r[colExSD];
                byCPT[cptKey] = (byCPT[cptKey] || 0) + q;
                cptKeyToDate[cptKey] = cpt;
            }
        }

        // NOVO: Preencher árvore SM → SC → CPT
        const sc = colSortCode ? (r[colSortCode] || 'UNKNOWN') : 'UNKNOWN';
        const cptKey = r[colExSD] || 'UNKNOWN';
        if (!smTree[sm]) smTree[sm] = {};
        if (!smTree[sm][sc]) smTree[sm][sc] = {};
        smTree[sm][sc][cptKey] = (smTree[sm][sc][cptKey] || 0) + q;
    }

    const topShipMethod = Object.entries(byShipMethod).sort((a, b) => b[1] - a[1])[0];
    const topGrouping   = Object.entries(byGrouping).sort((a, b) => b[1] - a[1])[0];
    const topSortCode   = colSortCode
        ? (Object.entries(bySortCode).sort((a, b) => b[1] - a[1])[0] || null)
        : null;

    const topCPTEntry = Object.entries(byCPT).sort((a, b) => b[1] - a[1])[0];
    const topCPT = topCPTEntry ? {
        date: cptKeyToDate[topCPTEntry[0]],
        units: topCPTEntry[1],
    } : null;

 // NOVO: Montar por CPT agrupado com destinos
    const topSM = topShipMethod ? topShipMethod[0] : null;
    let sortCodesWithCPTs = [];

    if (topSM && smTree[topSM]) {
        const byCPTDestino = {};

        for (const [sc, cpts] of Object.entries(smTree[topSM])) {
            const destino = sc;
            for (const [cptKey, units] of Object.entries(cpts)) {
                if (cptKey === 'UNKNOWN') continue;
                if (!byCPTDestino[cptKey]) byCPTDestino[cptKey] = {};
                byCPTDestino[cptKey][destino] = (byCPTDestino[cptKey][destino] || 0) + units;
            }
        }

        const cptArray = Object.entries(byCPTDestino)
            .map(([cptKey, destinos]) => {
                const totalUnits = Object.values(destinos).reduce((a, b) => a + b, 0);
                const d = cptKeyToDate[cptKey];
                let label = cptKey;
                if (d && !isNaN(d.getTime())) {
                    const dd = String(d.getDate()).padStart(2, '0');
                    const MM = String(d.getMonth() + 1).padStart(2, '0');
                    const hh = String(d.getHours()).padStart(2, '0');
                    const mm = String(d.getMinutes()).padStart(2, '0');
                    label = `${dd}/${MM} ${hh}:${mm}`;
                }
                const destinosList = Object.entries(destinos)
                    .sort((a, b) => b[1] - a[1])
                    .map(([dest, units]) => ({ destino: dest, units }));
                return { label, totalUnits, destinos: destinosList };
            })
            .sort((a, b) => b.totalUnits - a.totalUnits);

        // Filtrar apenas CPTs que somam ~70% do volume total
        const volumeTotal = cptArray.reduce((sum, c) => sum + c.totalUnits, 0);
        const limiar = volumeTotal * 0.7;
        let acumulado = 0;
        for (const item of cptArray) {
            item.destinos = item.destinos.slice(0, 2);
            sortCodesWithCPTs.push(item);
            acumulado += item.totalUnits;
            if (acumulado >= limiar) break;
        }
    }

    return {
        totalConstrainedUnits: total,
        byShipMethod,
        bySortCode,
        byGrouping,
        byCPT,
        groupingFieldName,
        topShipMethod: topShipMethod ? { name: topShipMethod[0], units: topShipMethod[1] } : null,
        topSortCode:   topSortCode   ? { name: topSortCode[0],   units: topSortCode[1]   } : null,
        topGrouping:   topGrouping   ? { name: topGrouping[0],   units: topGrouping[1]   } : null,
        topCPT,
        earliestCPT,
        tempoAteCPTMin: earliestCPT ? Math.round((earliestCPT.getTime() - Date.now()) / 60000) : null,
        rowCount: rows.length,
        sortCodeAvailable: !!colSortCode,
        sortCodesWithCPTs,  // NOVO
        queriedWorkpools: workpools,
        strict,
        debug: {
            headers: rows.length ? Object.keys(rows[0]) : [],
            detectedColumns: {
                qty: colQty,
                shipMethod: colShipMet,
                sortCode: colSortCode,
                exSD: colExSD,
                workpool: colWorkpool,
                processPath: colProcessPath,
            },
            sampleRows: rows.slice(0, 3),
            url,
        },
    };
},


        // ✅ GAMBLER (BL Target) — descoberto via observe.aka.amazon.com (CloudWatch).
        // Estratégia: abre aba escondida com URL do dashboard CloudWatch, espera o gráfico
        // renderizar, lê o span "[last: X.XX] TargetBacklogLevel" do DOM, fecha a aba.
        // Cache de 24h porque BL Target muda raramente (meses) — evita reabrir aba toda hora.
        async gambler(fc, { force = false, debug = false } = {}) {
            // Verifica cache antes de abrir aba
            if (!force && !debug) {
                const cached = GamblerCache.get(fc);
                if (cached != null) {
                    return { blTarget: cached.value, source: 'cache', age: cached.age };
                }
                // Fallback: hard-code do FC_CONFIG. BL Target real muda em escala de meses,
                // então um valor estático na config é honesto enquanto o cache de 24h expira.
                // Shift+click (force=true) força refresh via CloudWatch — útil quando o time
                // ajusta o target e o operador precisa do valor novo antes de 24h.
                const cfg = FC_CONFIG[fc];
                if (cfg && typeof cfg.blTarget === 'number' && Number.isFinite(cfg.blTarget)) {
                    return { blTarget: cfg.blTarget, source: 'config', age: 0 };
                }
            }

            // Mecanismo de handshake via GM_setValue (NÃO via URL — evita quebrar o parsing
            // do graph= JSON-encoded do CloudWatch). O worker em observe.aka lê esse marker.
            const handshakeKey = `tcap_handshake_${fc}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const requestPayload = {
                handshakeKey,
                fc,
                debug,
                createdAt: Date.now(),
                expiresAt: Date.now() + GAMBLER_FETCH_TIMEOUT_MS + 5000,
            };
            GM_setValue('tcap_active_gambler_request', JSON.stringify(requestPayload));
            GM_setValue(handshakeKey, null);

            // URL limpa, sem nosso parâmetro custom — o handshake vai pelo storage
            const url = GAMBLER_CW_TEMPLATE.replace(/__FC__/g, fc);

            return new Promise((resolve, reject) => {
                let tab;
                let pollInterval;
                const cleanup = (closeTab = true) => {
                    if (pollInterval) clearInterval(pollInterval);
                    GM_setValue('tcap_active_gambler_request', '');
                    GM_deleteValue(handshakeKey);
                    if (closeTab && tab && !tab.closed) {
                        try { tab.close(); } catch (e) { /* ignore */ }
                    }
                };

                const timeoutId = setTimeout(() => {
                    cleanup(!debug); // em debug, não fecha a aba pra usuário inspecionar
                    reject(new Error(`Timeout: gráfico do Gambler para ${fc} não respondeu em ${GAMBLER_FETCH_TIMEOUT_MS / 1000}s.${debug ? ' Aba mantida aberta para inspeção.' : ' Tente "🐞 Debug Gambler" pra ver o que rolou na aba.'}`));
                }, GAMBLER_FETCH_TIMEOUT_MS);

                tab = GM_openInTab(url, { active: false, insert: true });

                pollInterval = setInterval(() => {
                    const result = GM_getValue(handshakeKey, null);
                    if (result == null) return;

                    clearTimeout(timeoutId);
                    cleanup(!debug);

                    if (result.error) {
                        const err = new Error(result.error);
                        err.debugInfo = result.debugInfo;
                        reject(err);
                    } else {
                        GamblerCache.set(fc, result.value);
                        resolve({ blTarget: result.value, source: 'cloudwatch', age: 0 });
                    }
                }, 500);
            });
        },

        // ✅ LEDGER — ledger-na.qubit.a2z.com (tabela do load balancer com métricas BR)
        // Estratégia: aba auxiliar abre o Ledger com country=BR pré-filtrado,
        // worker espera tabela carregar, localiza linha do FC e lê células de
        // Total BL e Pickable BL.
        // Cache 5min porque métricas variam ao longo do dia.
        async ledger(fc, { force = false, debug = false } = {}) {
            if (!force && !debug) {
                const cached = LedgerCache.get(fc);
                if (cached != null) {
                    return { ...cached.value, source: 'cache', age: cached.age };
                }
            }

            const handshakeKey = `tcap_handshake_${fc}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const requestPayload = {
                handshakeKey,
                fc,
                debug,
                kind: 'ledger',
                createdAt: Date.now(),
                expiresAt: Date.now() + LEDGER_FETCH_TIMEOUT_MS + 5000,
            };
            GM_setValue('tcap_active_ledger_request', JSON.stringify(requestPayload));
            GM_setValue(handshakeKey, null);

            return new Promise((resolve, reject) => {
                let tab;
                let pollInterval;
                const cleanup = (closeTab = true) => {
                    if (pollInterval) clearInterval(pollInterval);
                    GM_setValue('tcap_active_ledger_request', '');
                    GM_deleteValue(handshakeKey);
                    if (closeTab && tab && !tab.closed) {
                        try { tab.close(); } catch (e) { /* ignore */ }
                    }
                };

                const timeoutId = setTimeout(() => {
                    cleanup(!debug);
                    reject(new Error(`Timeout: tabela do Ledger para ${fc} não respondeu em ${LEDGER_FETCH_TIMEOUT_MS / 1000}s.${debug ? ' Aba mantida aberta.' : ' Tente Alt+click pra modo debug.'}`));
                }, LEDGER_FETCH_TIMEOUT_MS);

                tab = GM_openInTab(LEDGER_URL, { active: false, insert: true });

                pollInterval = setInterval(() => {
                    const result = GM_getValue(handshakeKey, null);
                    if (result == null) return;
                    clearTimeout(timeoutId);
                    cleanup(!debug);
                    if (result.error) {
                        const err = new Error(result.error);
                        err.debugInfo = result.debugInfo;
                        reject(err);
                    } else {
                        LedgerCache.set(fc, { totalBL: result.totalBL, pickableBL: result.pickableBL });
                        resolve({ totalBL: result.totalBL, pickableBL: result.pickableBL, source: 'ledger', age: 0 });
                    }
                }, 500);
            });
        },

        // ✅ TCAP DASHBOARD — na.tcap.global-transportation-services.a2z.com
        // ESTRATÉGIA HTTP DIRETA (descoberta via spec do GTTInsiteTcapWebsiteFrontendUI):
        //   GET /api/tcaps                        → overview de todos FCs
        //   GET /api/tcaps/{fc}                   → detalhes do FC (root cause categories)
        //   GET /api/tcaps/{fc}/root-cause        → breakdown por carrier dentro de cada reason code
        //
        // Sem aba auxiliar, sem digitar filtro, sem clicar em painel: o cookie Midway
        // do navegador autentica a chamada GM_xmlhttpRequest direto na origem.
        // Cache 5min porque APSS gera snapshots a cada 5min.
        async tcapDashboard(fc, { force = false, debug = false } = {}) {
            if (!force && !debug) {
                const cached = TcapDashboardCache.get(fc);
                if (cached != null) {
                    return {
                        vol2h: cached.value,
                        reasonCode: cached.reasonCode,
                        carrierBreakdown: cached.carrierBreakdown,
                        source: 'cache',
                        age: cached.age,
                    };
                }
            }

            const base = TCAP_DASHBOARD_URL.replace(/\/#\/?$/, '').replace(/\/$/, '');
            // Endpoints provados pelo spec do GTTInsiteTcapWebsiteFrontendUI (mainline)
            const overviewUrl  = `${base}/api/tcaps`;
            const fcDetailUrl  = `${base}/api/tcaps/${encodeURIComponent(fc)}`;
            const rootCauseUrl = `${base}/api/tcaps/${encodeURIComponent(fc)}/root-cause`;

            const debugInfoChunks = [];
            const log = (msg) => { debugInfoChunks.push(msg); console.log('[TCAP HTTP]', msg); };

            // 1) Overview da rede — pega Vol 2h do FC alvo
            let vol2h = null;
            let overviewEntry = null;
            try {
                const ov = await CommonFunctions.withRetry('TCAP /api/tcaps',
                    () => CommonFunctions.gmFetch.get(overviewUrl, { 'Accept': 'application/json' }));
                const data = JSON.parse(ov.responseText);
                log(`overview: status=${ov.status}, type=${Array.isArray(data) ? 'array' : 'object'}, top-keys=${Object.keys(data).slice(0, 10).join(',')}`);
                const list = Array.isArray(data) ? data : (data.sites || data.tcaps || data.fcs || data.data || data.items || data.results || []);
                log(`overview list length: ${Array.isArray(list) ? list.length : 'not-array'}`);
                if (Array.isArray(list) && list.length > 0) {
                    log(`first entry keys: ${Object.keys(list[0]).join(',')}`);
                    log(`first entry sample (200 chars): ${JSON.stringify(list[0]).slice(0, 200)}`);
                }
                overviewEntry = Array.isArray(list) ? list.find(e =>
                    e && (e.siteName === fc || e.fcName === fc || e.fc === fc || e.warehouseId === fc || e.name === fc || e.id === fc)
                ) : null;
                if (overviewEntry) {
                    log(`FC entry found. Keys: ${Object.keys(overviewEntry).join(',')}`);
                    log(`FC entry full: ${JSON.stringify(overviewEntry).slice(0, 500)}`);

                    // Schema validado em GRU5 (mai/2026): campo único é `releasedHoursNext2`.
                    // Bate com a coluna visível na UI: "Units to be Released: Next 2 hours".
                    // Se a API mudar de nome, o log abaixo aponta exatamente o que olhar
                    // (chaves disponíveis no overviewEntry) sem precisar de fallback heurístico.
                    const raw = overviewEntry.releasedHoursNext2;

                    vol2h = (typeof raw === 'number' && Number.isFinite(raw)) ? raw : null;
                    if (vol2h == null) {
                        log(`vol2h NÃO encontrado: campo 'releasedHoursNext2' ausente ou inválido. Valor bruto: ${JSON.stringify(raw)}. Schema mudou? Chaves disponíveis: ${Object.keys(overviewEntry).join(', ')}`);
                    } else {
                        log(`vol2h capturado: ${vol2h}`);
                    }
                } else {
                    log(`FC ${fc} não encontrado em overview. Sample: ${JSON.stringify((Array.isArray(list) && list[0]) || data).slice(0, 300)}`);
                }
            } catch (e) {
                log(`overview falhou: ${e.message || e}`);
            }

            // 2) Site detail — root cause categories (CapacityNotAvailable, etc.)
            let topReason = null;
            try {
                const sd = await CommonFunctions.withRetry('TCAP /api/tcaps/{fc}',
                    () => CommonFunctions.gmFetch.get(fcDetailUrl, { 'Accept': 'application/json' }));
                const data = JSON.parse(sd.responseText);
                log(`site detail: status=${sd.status}, type=${Array.isArray(data) ? 'array' : 'object'}, top-keys=${Object.keys(data).slice(0, 10).join(',')}`);
                log(`site detail sample (300 chars): ${JSON.stringify(data).slice(0, 300)}`);
                const causes = data.rootCauses
                    || data.tcapRootCauses
                    || data.categories
                    || data.causes
                    || data.items
                    || data.data
                    || data.results
                    || (Array.isArray(data) ? data : null)
                    || [];
                log(`causes type: ${Array.isArray(causes) ? `array(${causes.length})` : typeof causes}`);
                if (Array.isArray(causes) && causes.length > 0) {
                    log(`first cause keys: ${Object.keys(causes[0]).join(',')}`);
                    log(`first cause sample: ${JSON.stringify(causes[0]).slice(0, 200)}`);
                    const sorted = [...causes].sort((a, b) =>
                        (b.numUnits || b.units || b.count || b.value || 0) - (a.numUnits || a.units || a.count || a.value || 0)
                    );
                    const top = sorted[0];
                    // Schema confirmado em mai/2026: campos são `rootCauseName` e `numUnits`,
                    // com `expandable: true` indicando que tem breakdown por carrier
                    const topName = top.rootCauseName || top.rootCauseId || top.name || top.reasonCode || top.rootCause || top.category || top.label || top.tcapRootCause;
                    const topUnits = top.numUnits || top.units || top.count || top.value || 0;
                    if (topName) {
                        topReason = {
                            name: topName,
                            id: top.rootCauseId || top.id || null,
                            expandable: !!top.expandable,
                            units: topUnits,
                            all: causes.reduce((acc, c) => {
                                const n = c.rootCauseName || c.rootCauseId || c.name || c.reasonCode || c.rootCause || c.category || c.label || c.tcapRootCause;
                                const u = c.numUnits || c.units || c.count || c.value || 0;
                                if (n) acc[n] = u;
                                return acc;
                            }, {}),
                        };
                        log(`top reason: ${topReason.name} (${topReason.units} un.) expandable=${topReason.expandable}`);
                    } else {
                        log(`não consegui extrair name de ${JSON.stringify(top)}`);
                    }
                }
            } catch (e) {
                log(`site detail falhou: ${e.message || e}`);
            }

            // 3) Root cause endpoint — breakdown por carrier dentro do CapacityNotAvailable
            // Schema descoberto: o reason code traz `expandable: true` quando tem breakdown.
            // Apenas CapacityNotAvailable é expandable (DeliversOnAddressClosureDate, MissesDeliveryPromise, etc. não).
            // Endpoint provável: /api/tcaps/{fc}/root-cause/{rootCauseId}
            // Tentamos vários paths em ordem por enquanto até confirmar.
            let carrierBreakdown = null;
            if (topReason && topReason.name === 'CapacityNotAvailable' && topReason.expandable) {
                const causeId = topReason.id || 'capacitynotavailable';
                const carrierUrlCandidates = [
                    `${base}/api/tcaps/${encodeURIComponent(fc)}/root-cause/${encodeURIComponent(causeId)}`,
                    `${base}/api/tcaps/${encodeURIComponent(fc)}/${encodeURIComponent(causeId)}`,
                    rootCauseUrl, // fallback original
                ];
                let lastErr = null;
                for (const url of carrierUrlCandidates) {
                    try {
                        const rc = await CommonFunctions.gmFetch.get(url, { 'Accept': 'application/json' });
                        if (rc.status >= 400) { log(`carrier endpoint ${url} → ${rc.status}, pulando`); continue; }
                        const data = JSON.parse(rc.responseText);
                        log(`carrier ${url} keys: ${Object.keys(data).join(',')}`);
                        log(`carrier sample: ${JSON.stringify(data).slice(0, 300)}`);
                        // Schema esperado análogo ao /api/tcaps/{fc}: array de objetos com rootCauseName + numUnits
                        // Mas pode vir aninhado em data.carriers, data.shipMethods, data.breakdown etc.
                        let carriers = data.carriers || data.shipMethods || data.shipMethodGroups || data.breakdown || data.rootCauses || data.causes;
                        if (!Array.isArray(carriers) && Array.isArray(data)) carriers = data;
                        if (!Array.isArray(carriers)) {
                            // Última tentativa: pega primeira propriedade que for array
                            const firstArrKey = Object.keys(data).find(k => Array.isArray(data[k]));
                            if (firstArrKey) carriers = data[firstArrKey];
                        }
                        if (Array.isArray(carriers) && carriers.length > 0) {
                            log(`carrier first item keys: ${Object.keys(carriers[0]).join(',')}`);
                            const sorted = [...carriers].sort((a, b) =>
                                (b.numUnits || b.units || b.count || b.value || 0) - (a.numUnits || a.units || a.count || a.value || 0)
                            );
                            const top = sorted[0];
                            const topName = top.rootCauseName || top.name || top.carrier || top.shipMethod || top.shipMethodGroup || top.shipMethodGroupName;
                            const topUnits = top.numUnits || top.units || top.count || top.value || 0;
                            if (topName) {
                                carrierBreakdown = {
                                    top: { name: topName, units: topUnits },
                                    all: carriers.reduce((acc, c) => {
                                        const n = c.rootCauseName || c.name || c.carrier || c.shipMethod || c.shipMethodGroup || c.shipMethodGroupName;
                                        const u = c.numUnits || c.units || c.count || c.value || 0;
                                        if (n) acc[n] = u;
                                        return acc;
                                    }, {}),
                                };
                                log(`top carrier: ${carrierBreakdown.top.name} (${carrierBreakdown.top.units} un.)`);
                                break; // achou, sai do loop de URLs candidatas
                            }
                        } else {
                            log(`carriers não encontrados em formato esperado nessa URL`);
                        }
                    } catch (e) {
                        lastErr = e;
                        log(`carrier endpoint ${url} falhou: ${e.message || e}`);
                    }
                }
                if (!carrierBreakdown) {
                    log(`nenhum dos endpoints de carrier funcionou. Último erro: ${lastErr?.message || '(none)'}`);
                }
            } else if (topReason) {
                log(`top reason ${topReason.name} não é expandable — sem breakdown de carrier`);
            }

// ─────────────────────────────────────────────────────────────────────
// STEP 3 — Sub-category breakdown (ex: ATS Sort Center dentro de CapacityNotAvailable)
// Endpoint: /api/tcaps/{fc}/root-cause/{rootCauseId}
// Retorna: array de { rootCauseName (=subcategoria), numUnits, expandable, rootCauseId }
// ─────────────────────────────────────────────────────────────────────
let subCategoryBreakdown = null;
let topSubCategory = null;
let laneBreakdown = null;
let earliestCPTFromLanes = null;
let byCPTFromLanes = {};
let cptKeyToDateLanes = {};

if (topReason && topReason.expandable) {
    const causeId = topReason.id || topReason.name.toLowerCase().replace(/\s+/g, '');
    const subCatUrlCandidates = [
        `${base}/api/tcaps/${encodeURIComponent(fc)}/root-cause/${encodeURIComponent(causeId)}`,
        `${base}/api/tcaps/${encodeURIComponent(fc)}/root-cause/${encodeURIComponent(topReason.name)}`,
        `${base}/api/tcaps/${encodeURIComponent(fc)}/${encodeURIComponent(causeId)}`,
    ];

    for (const url of subCatUrlCandidates) {
        try {
            const res = await CommonFunctions.gmFetch.get(url, { 'Accept': 'application/json' });
            if (res.status >= 400) { log(`subcat ${url} → ${res.status}, pulando`); continue; }

            const data = JSON.parse(res.responseText);
            log(`subcat ${url} keys: ${Object.keys(data).join(',')}`);

            let items = data.rootCauses || data.subCategories || data.carriers
                || data.shipMethodGroups || data.breakdown || data.causes
                || data.items || data.data || data.results;
            if (!Array.isArray(items) && Array.isArray(data)) items = data;
            if (!Array.isArray(items)) {
                const firstArr = Object.keys(data).find(k => Array.isArray(data[k]));
                if (firstArr) items = data[firstArr];
            }

            if (Array.isArray(items) && items.length > 0) {
                log('subcat raw item: ' + JSON.stringify(items));
                const normalized = items.map(item => ({
                    name: item.subcategoryName || item.rootCauseName || item.name || item.carrier || item.shipMethodGroup || item.category || item.label || 'UNKNOWN',
                    id:         item.subcategoryId || item.rootCauseId || item.id || null,
                    units:      item.numUnits       || item.units || item.count || item.value || 0,
                    expandable: !!item.expandable,
                })).sort((a, b) => b.units - a.units);

                topSubCategory = normalized[0] || null;
                subCategoryBreakdown = {
                    top: topSubCategory,
                    all: normalized,
                    totalUnits: normalized.reduce((sum, x) => sum + x.units, 0),
                };
                log(`top subcat: ${topSubCategory.name} (${topSubCategory.units} un.)`);
                break;
            }
        } catch (e) {
            log(`subcat url ${url} falhou: ${e.message || e}`);
        }
    }
}

// ─────────────────────────────────────────────────────────────────────
// STEP 4 — Lane breakdown dentro do top sub-category
// (ex: GRU9→CGH7 AMTRAN 9357un, GRU9→GIG7 AMTRAN 5331un, ...)
// Colunas esperadas: Cap Type, Origin Node, Ship Method, Destination,
//                    Sort Code, CPT, EAD, Measurement, Cap, TCAP Units
// ─────────────────────────────────────────────────────────────────────

if (subCategoryBreakdown && subCategoryBreakdown.all) { const allSubs = subCategoryBreakdown.all; const totalSubUnits = allSubs.reduce((sum, s) => sum + s.units, 0); const subThreshold = totalSubUnits * 0.5; let subAcumulado = 0; let subsParaExpandir = [];

for (const sub of allSubs) { if (sub.expandable) { subsParaExpandir.push(sub); subAcumulado += sub.units; if (subAcumulado >= subThreshold) break; } }

const topCauseId = topReason.id || topReason.name.toLowerCase().replace(/\s+/g, ''); let allLanesFromAllSubs = [];

for (const sub of subsParaExpandir) { const subId = sub.id || sub.name.toLowerCase().replace(/\s+/g, '_'); const laneUrl = base + '/api/tcaps/' + encodeURIComponent(fc) + '/root-cause/' + encodeURIComponent(topCauseId) + '/' + encodeURIComponent(subId) + '/lanes';

log('tentando lane URL: ' + laneUrl); try { const res = await CommonFunctions.gmFetch.get(laneUrl, { 'Accept': 'application/json' }); if (res.status >= 400) { log('lanes ' + laneUrl + ' → ' + res.status + ', pulando'); continue; }

const data = JSON.parse(res.responseText); log('lane response raw: ' + res.responseText.slice(0, 500));

let items = null; if (data.lanes && Array.isArray(data.lanes)) { items = data.lanes; } else { items = data.shipments || data.rows || data.items || data.data || data.results || data.constraints; if (!Array.isArray(items) && Array.isArray(data)) items = data; if (!Array.isArray(items)) { const firstArr = Object.keys(data).find(k => Array.isArray(data[k])); if (firstArr) items = data[firstArr]; } }
if (Array.isArray(items) && items.length > 0) { log('lanes items: ' + items.length + ', first keys: ' + Object.keys(items).join(','));

const normalized = items.map(item => ({ capType: item.capType || item.cap_type || null, originNode: item.originNode || item.origin_node || item.warehouseId || null, shipMethod: item.shipMethod || item.ship_method || item.carrier || null, shippingLane: item.shippingLane || item.shipping_lane || null, destination: item.destination || item.Destination || item.dest || item.sortCode || null,carrierDeliveryArea: item.carrierDeliveryArea || item.carrier_delivery_area || null, sortCode: item.sortCode || item.sort_code || null, cpt: item.cpt || item.CPT || item.cutoffTime || null, ead: item.ead || item.EAD || item.expectedArrivalDate || null, measurement: item.measurement || item.Measurement || null, cap: item.cap || item.Cap || item.capacityLimit || 0, tcapUnits: item.tcapUnits || item.numUnits || item.units || item.tcap_units || 0, sog: item.sog || item.SOG || null, subcategoryId: subId, })).sort((a, b) => b.tcapUnits - a.tcapUnits);

allLanesFromAllSubs = allLanesFromAllSubs.concat(normalized); log('top lane de ' + subId + ': ' + (normalized && normalized.originNode) + '→' + (normalized && normalized.destination) + ' = ' + (normalized && normalized.tcapUnits) + ' un.'); } } catch (e) { log('lanes url ' + laneUrl + ' falhou: ' + (e.message || e)); } }
if (allLanesFromAllSubs.length > 0) { allLanesFromAllSubs.sort((a, b) => b.tcapUnits - a.tcapUnits); laneBreakdown = { top: allLanesFromAllSubs || null, all: allLanesFromAllSubs, totalUnits: allLanesFromAllSubs.reduce((sum, x) => sum + x.tcapUnits, 0), topLanes: allLanesFromAllSubs.slice(0, 10), }; log('total lanes: ' + allLanesFromAllSubs.length + ', top: ' + laneBreakdown.top.originNode + '→' + laneBreakdown.top.destination + ' = ' + laneBreakdown.top.tcapUnits + ' un.');  for (const lane of allLanesFromAllSubs) {
            if (!lane.cpt) continue;
            const cptDate = new Date(lane.cpt);
            if (isNaN(cptDate) || cptDate.getTime() <= Date.now()) continue;
            if (!earliestCPTFromLanes || cptDate < earliestCPTFromLanes) {
                earliestCPTFromLanes = cptDate;
            }
            const cptKey = lane.cpt;
            byCPTFromLanes[cptKey] = (byCPTFromLanes[cptKey] || 0) + (lane.tcapUnits || 0);
            cptKeyToDateLanes[cptKey] = cptDate;
        }

    }
}


            if (vol2h == null && !topReason) {
                const err = new Error(`TCAP HTTP API não retornou dados para ${fc}. Possíveis causas: Midway expirado, FC inválido, schema mudou.`);
                err.debugInfo = debugInfoChunks.join('\n');
                throw err;
            }


const topCPTEntryLanes = Object.entries(byCPTFromLanes).sort((a, b) => b - a);
const topCPTFromLanes = topCPTEntryLanes ? {
    date: cptKeyToDateLanes[topCPTEntryLanes],
    units: topCPTEntryLanes,
} : null;

const tempoAteCPTMinFromLanes = earliestCPTFromLanes
    ? Math.round((earliestCPTFromLanes.getTime() - Date.now()) / 60000)
    : null;
            const result = {
                vol2h,
                reasonCode: topReason ? { ...topReason, carrierBreakdown } : null,
                carrierBreakdown,
                source: 'http-api',
                age: 0,
                debugInfo: debugInfoChunks.join('\n'),
                subCategoryBreakdown,
                laneBreakdown,
                earliestCPT: earliestCPTFromLanes,
                tempoAteCPTMin: tempoAteCPTMinFromLanes,
                topCPT: topCPTFromLanes,
            };

            TcapDashboardCache.set(fc, {
                vol2h,
                reasonCode: topReason,
                carrierBreakdown,
                subCategoryBreakdown,
                laneBreakdown,
                earliestCPT: earliestCPTFromLanes,
                tempoAteCPTMin: tempoAteCPTMinFromLanes,
                topCPT: topCPTFromLanes,
            });

            return result;
        },

        // ✅ ATROPS — atrops-web-na.amazon.com (CSV gzipado autenticado por Midway)
        // Endpoint REAL descoberto via source code de ATROPSWebsiteContent (mainline):
        //   /shipment_constraint_analysis/download_constrained_shipment_csv?warehousename={FC}
        // Conforme SOP Passo 2 (Micro Análise) e Passo Final (template Caso 2):
        //   - TransConstraintReasonCode → confirma critério 5 da matriz (validação cruzada com TCAP Dash)
        //   - NextAvailableTime(America/Sao_Paulo) → "Release previsto" do Caso 2
        async atrops(fc, { force = false, debug = false } = {}) {
            if (!force && !debug) {
                const cached = AtropsCache.get(fc);
                if (cached != null) {
                    return { ...cached.value, source: 'cache', age: cached.age };
                }
            }

            const cfg = FC_CONFIG[fc] || { region: DEFAULT_REGION };
            const base = ATROPS_BASE[cfg.region] || ATROPS_BASE.iad;
            const url = `${base}/shipment_constraint_analysis/download_constrained_shipment_csv?warehousename=${encodeURIComponent(fc)}`;

            const debugInfoChunks = [];
            const log = (m) => { debugInfoChunks.push(m); console.log('[ATROPS]', m); };

            // 1) Baixa o CSV gzipado como binary (servidor manda gzip cru no body,
            // não via Content-Encoding — Tampermonkey não descompacta automático)
            let arrBuf;
            try {
                const res = await CommonFunctions.gmFetch.getBinary(url);
                arrBuf = res.response;
                log(`HTTP ${res.status}, ${arrBuf.byteLength} bytes (binary)`);
            } catch (e) {
                const err = new Error(`ATROPS download falhou: ${e.message || e}`);
                err.debugInfo = debugInfoChunks.join('\n');
                throw err;
            }

            // 2) Decode: gzip via pako (JS puro, robusto a CSP), com fallback DecompressionStream
            let csvText;
            try {
                if (CommonFunctions.isGzipBuffer(arrBuf)) {
                    log(`detectado gzip magic (1F 8B), descomprimindo...`);
                    csvText = await Promise.race([
                        CommonFunctions.gunzipToString(arrBuf, log),
                        new Promise((_, rej) => setTimeout(() =>
                            rej(new Error('gunzip timeout 15s')), 15000)),
                    ]);
                    log(`gunzip OK: ${csvText.length} chars`);
                } else {
                    log('SEM gzip magic — decodificando como UTF-8');
                    csvText = CommonFunctions.arrayBufferToString(arrBuf);
                }
            } catch (e) {
                log(`erro decode: ${e?.message || e}`);
                const err = new Error(`ATROPS decode falhou: ${e.message || e}`);
                err.debugInfo = debugInfoChunks.join('\n');
                throw err;
            }

            log(`CSV: ${csvText.length} chars, ~${(csvText.match(/\n/g) || []).length} linhas`);
            log(`primeiros 200 chars: ${csvText.slice(0, 200).replace(/\n/g, ' \\n ')}`);

            // 3) Parse CSV
            const rows = CommonFunctions.csvToObjects(csvText);
            if (rows.length === 0) {
                log('CSV vazio — sem shipments constrained no momento');
                const result = {
                    constrainedCount: 0,
                    topReasonCode: null,
                    earliestNextAvailable: null,
                    releasePrevisto: null,
                    byReasonCode: {},
                    byShipMethod: {},
                };
                AtropsCache.set(fc, result);
                return { ...result, source: 'atrops', age: 0, debugInfo: debugInfoChunks.join('\n') };
            }

            log(`headers: ${Object.keys(rows[0]).slice(0, 15).join(',')}`);

            // Mapeia colunas com tolerância a variações de nome
            const findCol = (...candidates) => {
                const headers = Object.keys(rows[0]);
                for (const c of candidates) {
                    const m = headers.find(h => h && h.toLowerCase().replace(/\s+/g, '') === c.toLowerCase().replace(/\s+/g, ''));
                    if (m) return m;
                }
                return null;
            };
            const colReason = findCol('TransConstraintReasonCode', 'transConstraintReasonCode', 'ReasonCode');
            const colNextAvail = findCol(
                'NextAvailableTime(America/Sao_Paulo)',
                'NextAvailableTimeAmericaSaoPaulo',
                'NextAvailableTime',
                'nextAvailableTime'
            );
            // Schema real do CSV ATROPS (validado em GRU5 mai/2026): coluna é "ExSDMethod",
            // não "ShipMethod". Granularidade SLA-específica (AMZL_BR_NEXT, TEXBR_EXPRESS).
            const colShipMethod = findCol('ExSDMethod', 'exSDMethod', 'ShipMethod', 'shipMethod');
            const colShipmentId = findCol('ShipmentId', 'shipmentId');
            const colWarehouseId = findCol('WarehouseId', 'warehouseId');

            log(`mapeamento: reason=${colReason}, nextAvail=${colNextAvail}, shipMethod=${colShipMethod}`);

            // Agrega por reason code e ship method, descobre next available mais cedo
            // Schema real do NextAvailableTime: pode ser "5/14/2026 9:00" (US format) OU
            // string literal como "All Pickups Constrained" (capacidade fechada permanente).
            let earliestNext = null;
            let earliestNextRaw = null;
            let allPickupsConstrainedCount = 0;
            const byReason = {};
            const byShipMethod = {};

            // Parser tolerante: aceita "M/D/YYYY H:MM" (US), "DD/MM/YYYY HH:MM", ISO, etc.
            const parseAtropsDate = (raw) => {
                if (!raw || typeof raw !== 'string') return null;
                const trimmed = raw.trim();
                if (!trimmed) return null;

                // 1) Tenta US format M/D/YYYY H:MM (ou MM/DD/YYYY HH:MM)
                const usMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/);
                if (usMatch) {
                    const [, m, d, y, h, min] = usMatch;
                    return new Date(parseInt(y), parseInt(m) - 1, parseInt(d), parseInt(h), parseInt(min));
                }

                // 2) ISO ou variantes que Date entende direto
                const iso = new Date(trimmed.replace(' ', 'T'));
                if (!isNaN(iso.getTime())) return iso;

                return null;
            };

            for (const r of rows) {
                const reason = colReason ? (r[colReason] || 'UNKNOWN') : 'UNKNOWN';
                byReason[reason] = (byReason[reason] || 0) + 1;

                if (colShipMethod) {
                    const sm = r[colShipMethod] || 'UNKNOWN';
                    byShipMethod[sm] = (byShipMethod[sm] || 0) + 1;
                }

                if (colNextAvail && r[colNextAvail]) {
                    const raw = r[colNextAvail].trim();
                    // Caso especial: "All Pickups Constrained" = sem release previsto
                    if (/all pickups constrained/i.test(raw)) {
                        allPickupsConstrainedCount++;
                        continue;
                    }
                    const d = parseAtropsDate(raw);
                    if (d && d.getTime() > Date.now()) {
                        if (!earliestNext || d < earliestNext) {
                            earliestNext = d;
                            earliestNextRaw = raw;
                        }
                    }
                }
            }

            log(`shipments com "All Pickups Constrained": ${allPickupsConstrainedCount}`);

            // Top reason code (geralmente CapacityNotAvailable)
            const sortedReasons = Object.entries(byReason).sort((a, b) => b[1] - a[1]);
            const topReason = sortedReasons[0] ? { name: sortedReasons[0][0], count: sortedReasons[0][1] } : null;

            // Release previsto formatado HH:MM (formato do template Caso 2)
            const releasePrevisto = earliestNext
                ? `${String(earliestNext.getHours()).padStart(2, '0')}:${String(earliestNext.getMinutes()).padStart(2, '0')}`
                : null;

            log(`top reason: ${topReason?.name} (${topReason?.count})`);
            log(`earliest next available: ${earliestNextRaw} → ${releasePrevisto}`);

            const result = {
                constrainedCount: rows.length,
                topReasonCode: topReason,
                earliestNextAvailable: earliestNextRaw,
                releasePrevisto,
                allPickupsConstrainedCount,
                allPickupsConstrained: allPickupsConstrainedCount > 0 && !earliestNext,
                byReasonCode: byReason,
                byShipMethod,
            };

            AtropsCache.set(fc, result);
            return { ...result, source: 'atrops', age: 0, debugInfo: debugInfoChunks.join('\n') };
        },
    };

    // ─────────────────────────────────────────────────────────────────────
    // 4b. GAMBLER CACHE — persistente entre sessões (BL Target muda raramente)
    // ─────────────────────────────────────────────────────────────────────
    const GAMBLER_CACHE_VERSION = 2; // bump quando a heurística de leitura muda — invalida cache antigo
    const GamblerCache = {
        load() {
            try {
                const obj = JSON.parse(GM_getValue(GAMBLER_CACHE_KEY, '{}')) || {};
                // Invalida cache de versão anterior (ex: valores capturados com regex bugado)
                if (obj.__version !== GAMBLER_CACHE_VERSION) {
                    return { __version: GAMBLER_CACHE_VERSION };
                }
                return obj;
            }
            catch { return { __version: GAMBLER_CACHE_VERSION }; }
        },
        save(data) {
            data.__version = GAMBLER_CACHE_VERSION;
            GM_setValue(GAMBLER_CACHE_KEY, JSON.stringify(data));
        },
        get(fc) {
            const all = this.load();
            const entry = all[fc];
            if (!entry || typeof entry !== 'object' || !entry.at) return null;
            const age = Date.now() - entry.at;
            if (age > GAMBLER_CACHE_TTL_MS) return null;
            return { value: entry.value, age };
        },
        set(fc, value) {
            const all = this.load();
            all[fc] = { value, at: Date.now() };
            this.save(all);
        },
        clear(fc) {
            const all = this.load();
            if (fc) delete all[fc]; else for (const k in all) if (k !== '__version') delete all[k];
            this.save(all);
        },
    };

    // ─────────────────────────────────────────────────────────────────────
    // 4b2. LEDGER CACHE — TTL curto (5min) porque BL flutua ao longo do dia
    // ─────────────────────────────────────────────────────────────────────
    const LEDGER_CACHE_VERSION = 1;
    const LedgerCache = {
        load() {
            try {
                const obj = JSON.parse(GM_getValue(LEDGER_CACHE_KEY, '{}')) || {};
                if (obj.__version !== LEDGER_CACHE_VERSION) return { __version: LEDGER_CACHE_VERSION };
                return obj;
            } catch { return { __version: LEDGER_CACHE_VERSION }; }
        },
        save(data) {
            data.__version = LEDGER_CACHE_VERSION;
            GM_setValue(LEDGER_CACHE_KEY, JSON.stringify(data));
        },
        get(fc) {
            const all = this.load();
            const entry = all[fc];
            if (!entry || typeof entry !== 'object' || !entry.at) return null;
            const age = Date.now() - entry.at;
            if (age > LEDGER_CACHE_TTL_MS) return null;
            return { value: entry.value, age };
        },
        set(fc, value) {
            const all = this.load();
            all[fc] = { value, at: Date.now() };
            this.save(all);
        },
        clear(fc) {
            const all = this.load();
            if (fc) delete all[fc]; else for (const k in all) if (k !== '__version') delete all[k];
            this.save(all);
        },
    };

    // ─────────────────────────────────────────────────────────────────────
    // 4b3. TCAP DASHBOARD CACHE — TTL curto (5min)
    // ─────────────────────────────────────────────────────────────────────
    const TCAP_DASHBOARD_CACHE_VERSION = 1;
    const TcapDashboardCache = {
        load() {
            try {
                const obj = JSON.parse(GM_getValue(TCAP_DASHBOARD_CACHE_KEY, '{}')) || {};
                if (obj.__version !== TCAP_DASHBOARD_CACHE_VERSION) return { __version: TCAP_DASHBOARD_CACHE_VERSION };
                return obj;
            } catch { return { __version: TCAP_DASHBOARD_CACHE_VERSION }; }
        },
        save(data) {
            data.__version = TCAP_DASHBOARD_CACHE_VERSION;
            GM_setValue(TCAP_DASHBOARD_CACHE_KEY, JSON.stringify(data));
        },
get(fc) { const all = this.load(); const entry = all[fc]; if (!entry || typeof entry !== 'object' || !entry.at) return null; const age = Date.now() - entry.at; if (age > TCAP_DASHBOARD_CACHE_TTL_MS) return null; return { value: entry.value && entry.value.vol2h, reasonCode: entry.value && entry.value.reasonCode, carrierBreakdown: entry.value && entry.value.carrierBreakdown, subCategoryBreakdown: entry.value && entry.value.subCategoryBreakdown, laneBreakdown: entry.value && entry.value.laneBreakdown, age, }; },

        set(fc, value) {
            const all = this.load();
            all[fc] = { value, at: Date.now() };
            this.save(all);
        },
        clear(fc) {
            const all = this.load();
            if (fc) delete all[fc]; else for (const k in all) if (k !== '__version') delete all[k];
            this.save(all);
        },
    };

    // ─────────────────────────────────────────────────────────────────────
    // 4b4. ATROPS CACHE — TTL 5min (CSV regenerado periodicamente pelo APSS)
    // ─────────────────────────────────────────────────────────────────────
    const ATROPS_CACHE_VERSION = 1;
    const AtropsCache = {
        load() {
            try {
                const obj = JSON.parse(GM_getValue(ATROPS_CACHE_KEY, '{}')) || {};
                if (obj.__version !== ATROPS_CACHE_VERSION) return { __version: ATROPS_CACHE_VERSION };
                return obj;
            } catch { return { __version: ATROPS_CACHE_VERSION }; }
        },
        save(data) {
            data.__version = ATROPS_CACHE_VERSION;
            GM_setValue(ATROPS_CACHE_KEY, JSON.stringify(data));
        },
        get(fc) {
            const all = this.load();
            const entry = all[fc];
            if (!entry || typeof entry !== 'object' || !entry.at) return null;
            const age = Date.now() - entry.at;
            if (age > ATROPS_CACHE_TTL_MS) return null;
            return { value: entry.value, age };
        },
        set(fc, value) {
            const all = this.load();
            all[fc] = { value, at: Date.now() };
            this.save(all);
        },
        clear(fc) {
            const all = this.load();
            if (fc) delete all[fc]; else for (const k in all) if (k !== '__version') delete all[k];
            this.save(all);
        },
    };

    // ─────────────────────────────────────────────────────────────────────
    // 4d. LEDGER WORKER — roda em ledger-na.qubit.a2z.com OU ledger.qubit.amazon.dev
    // Estratégia: localizar a linha do FC alvo na tabela e ler 2 células:
    //   - Total BL: "Days Of Backlog w/ Total Gambler Holds Units (IPT 3-day)"
    //   - Pickable BL: "Pickable Backlog without FRACS"
    // ─────────────────────────────────────────────────────────────────────
    function isLedgerPage() {
        const h = location.hostname;
        // Domínio canônico atual: ledger-{region}.qubit.a2z.com
        // Antigo (caso ainda exista): ledger.qubit.amazon.dev
        return /\.qubit\.a2z\.com$/.test(h) || h.endsWith('qubit.amazon.dev');
    }

    function readActiveLedgerRequest() {
        try {
            const raw = GM_getValue('tcap_active_ledger_request', '');
            if (!raw) return null;
            const req = JSON.parse(raw);
            if (!req || !req.handshakeKey) return null;
            if (req.expiresAt && Date.now() > req.expiresAt) return null;
            return req;
        } catch { return null; }
    }

    // Heurística: aceita matches por palavras-chave (case + space insensitive).
    // Total BL precisa ter "days" + "backlog" + ("gambler" OR "holds") OR
    // ser exatamente "Days Of Backlog w/ Total Gambler Holds Units (IPT 3-day)"
    function isTotalBLHeader(txt) {
        const t = (txt || '').toLowerCase().replace(/\s+/g, ' ').trim();
        return /days.*backlog/i.test(t) && /(gambler|holds)/i.test(t);
    }

    // Pickable BL: "Pickable Backlog without FRACS" (sem "with")
    function isPickableBLHeader(txt) {
        const t = (txt || '').toLowerCase().replace(/\s+/g, ' ').trim();
        if (!/pickable/i.test(t) || !/backlog/i.test(t)) return false;
        // Excluir "with FRACS" — queremos "without FRACS"
        if (/with\s+fracs/i.test(t) && !/without\s+fracs/i.test(t)) return false;
        return /without\s+fracs/i.test(t) || (/pickable\s+backlog$/i.test(t));
    }

    function findHeaderColumnIndices(table) {
        // Cobre 3 formatos:
        //   1. <table> nativo (thead tr th)
        //   2. Cloudscape/role-based ([role="columnheader"])
        //   3. react-table v6 (.rt-thead .rt-th com .rt-resizable-header-content interno)
        let headerCells = [];

        // 1. <table> nativo
        const headRow = table.querySelector('thead tr');
        if (headRow) {
            headerCells = Array.from(headRow.querySelectorAll('th, td'));
        }

        // 2. Virtual table com role
        if (headerCells.length === 0) {
            const rowEl = table.querySelector('[role="row"]');
            if (rowEl) {
                headerCells = Array.from(rowEl.querySelectorAll('[role="columnheader"], th'));
            }
        }
        if (headerCells.length === 0) {
            headerCells = Array.from(table.querySelectorAll('[role="columnheader"]'));
        }

        // 3. react-table v6 — usa SEMPRE o primeiro .rt-thead.-header (não o .rt-thead.-filters
        // que tem inputs em vez de texto). Senão pega qualquer .rt-thead.
        if (headerCells.length === 0) {
            const reactHeader = table.querySelector('.rt-thead.-header')
                || table.querySelector('.rt-thead');
            if (reactHeader) {
                headerCells = Array.from(reactHeader.querySelectorAll('.rt-th'));
            }
        }

        // 4. Último recurso: primeiro <tr>
        if (headerCells.length === 0) {
            const firstRow = table.querySelector('tr');
            if (firstRow) headerCells = Array.from(firstRow.querySelectorAll('th, td'));
        }

        // Pra react-table v6, pegamos o texto do .rt-resizable-header-content (não do .rt-th
        // inteiro, que pode incluir botão de resize, ícones, etc.)
        const getHeaderText = (h) => {
            const inner = h.querySelector('.rt-resizable-header-content');
            return ((inner || h).textContent || '').trim();
        };

        let totalBL = -1, pickableBL = -1, fcCol = -1;
        const headerTexts = headerCells.map(getHeaderText);
        headerTexts.forEach((txt, i) => {
            if (totalBL < 0 && isTotalBLHeader(txt)) totalBL = i;
            if (pickableBL < 0 && isPickableBLHeader(txt)) pickableBL = i;
            if (fcCol < 0 && /^\s*fc(\s+name)?\s*$/i.test(txt)) fcCol = i;
        });
        return { totalBL, pickableBL, fcCol, headers: headerTexts };
    }

    function findFCRow(table, fc, fcCol) {
        // 4 formatos: native <tr>, role="row", react-table .rt-tr no body, fallback
        let allRows = [];
        // Native + role
        const nativeRows = Array.from(table.querySelectorAll('tbody tr, tr'));
        const virtualRows = Array.from(table.querySelectorAll('[role="row"]'));
        // react-table v6: linhas de DADOS estão em .rt-tbody .rt-tr (NÃO em .rt-thead)
        const reactBody = table.querySelector('.rt-tbody');
        const reactDataRows = reactBody ? Array.from(reactBody.querySelectorAll('.rt-tr')) : [];

        // Prefere react-table data rows quando disponíveis (evita pegar a filter row)
        if (reactDataRows.length > 0) allRows = reactDataRows;
        else if (nativeRows.length > 0) allRows = nativeRows;
        else allRows = virtualRows;

        for (const row of allRows) {
            const cells = Array.from(row.querySelectorAll(
                '.rt-td, td, th, [role="cell"], [role="gridcell"]'
            ));
            if (cells.length === 0) continue;
            const candidateCells = fcCol >= 0 && cells[fcCol] ? [cells[fcCol]] : cells.slice(0, 3);
            for (const c of candidateCells) {
                const txt = (c.textContent || '').trim();
                if (txt === fc || txt.startsWith(fc + ' ') || new RegExp(`\\b${fc}\\b`).test(txt)) {
                    return { row, cells };
                }
            }
        }
        return null;
    }

    function parseNumberCell(cell) {
        if (!cell) return null;
        const txt = (cell.textContent || '').trim();
        // Remove separadores comuns mas preserva ponto decimal. Aceita números negativos e "N/A"
        const m = txt.match(/-?\d+(?:[.,]\d+)?/);
        if (!m) return null;
        const num = parseFloat(m[0].replace(',', '.'));
        return isNaN(num) ? null : num;
    }

    async function runLedgerWorker() {
        const req = readActiveLedgerRequest();
        if (!req) return;

        console.log('[TCAP Worker] Ledger worker ativo:', req);
        const overlay = makeWorkerOverlay();
        overlay.innerHTML = `🔄 <strong>TCAP Helper Worker</strong> — capturando Total BL e Pickable BL para <strong>${req.fc}</strong>${req.debug ? ' <span style="color:#ffc107">(DEBUG)</span>' : ''}<br><span style="font-weight:400;font-size:12px">aguardando tabela do Ledger renderizar…</span>`;

        const respond = (payload) => GM_setValue(req.handshakeKey, payload);

        const finishOK = (totalBL, pickableBL, debugInfo) => {
            respond({ totalBL, pickableBL });
            overlay.style.background = '#155724';
            overlay.innerHTML = `✅ <strong>${req.fc}</strong>: Total BL = <strong>${totalBL}</strong>, Pickable BL = <strong>${pickableBL}</strong>` +
                (req.debug ? `<br><br><pre style="font:11px monospace;white-space:pre-wrap;max-height:30vh;overflow:auto">${debugInfo}</pre><em>Debug: aba mantida aberta.</em>` : '<br><span style="font-weight:400;font-size:12px">fechando aba…</span>');
            if (!req.debug) setTimeout(() => window.close(), 1500);
        };

        const finishFail = (msg, debugInfo) => {
            respond({ error: msg, debugInfo });
            overlay.style.background = '#721c24';
            overlay.innerHTML = `❌ <strong>${msg}</strong>` +
                (debugInfo ? `<br><br><pre style="font:11px monospace;white-space:pre-wrap;max-height:35vh;overflow:auto">${debugInfo}</pre>` : '');
            if (!req.debug) setTimeout(() => window.close(), 8000);
        };

        // Detecção de redirect Midway — aborta cedo se não estamos numa origem Ledger
        const detectMidway = () => {
            const h = location.hostname;
            const isOnLedger = /\.qubit\.a2z\.com$/.test(h) || h.endsWith('qubit.amazon.dev');
            if (!isOnLedger) {
                return `Aba foi redirecionada para ${h}. Provável Midway expirado — abra o Ledger manualmente, faça login, e tente de novo.`;
            }
            const html = document.body ? document.body.textContent || '' : '';
            if (/scan your badge|midway authentication|please log in/i.test(html.slice(0, 5000))) {
                return 'Página de login detectada (Midway/badge). Faça login no Ledger e tente de novo.';
            }
            return null;
        };

        const startedAt = Date.now();
        const deadline = startedAt + LEDGER_FETCH_TIMEOUT_MS - 5000;
        let lastDebugSnapshot = '';

        while (Date.now() < deadline) {
            const elapsed = Math.round((Date.now() - startedAt) / 1000);

            const midwayMsg = detectMidway();
            if (midwayMsg) return finishFail(midwayMsg);

            // Procura tanto <table> quanto virtual tables (Cloudscape/React)
            const nativeTables = Array.from(document.querySelectorAll('table'));
            const virtualTables = Array.from(document.querySelectorAll('[role="table"], [role="grid"]'));
            const allTables = [...nativeTables, ...virtualTables];

            overlay.querySelector('span').textContent = `aguardando… ${elapsed}s. <table>: ${nativeTables.length} · virtual: ${virtualTables.length}.`;

            for (const table of allTables) {
                const { totalBL: tCol, pickableBL: pCol, fcCol, headers } = findHeaderColumnIndices(table);
                if (tCol < 0 && pCol < 0) continue;

                const found = findFCRow(table, req.fc, fcCol);
                if (!found) {
                    if (req.debug) {
                        lastDebugSnapshot = `Tabela com headers achados mas FC ${req.fc} não localizado.\nHeaders (${headers.length}): ${JSON.stringify(headers.slice(0, 20), null, 2)}\nLinhas na tabela: ${table.querySelectorAll('tr, [role="row"]').length}`;
                    }
                    continue;
                }

                const cells = found.cells;
                const totalBL    = tCol >= 0 ? parseNumberCell(cells[tCol]) : null;
                const pickableBL = pCol >= 0 ? parseNumberCell(cells[pCol]) : null;

                if (totalBL == null && pickableBL == null) {
                    lastDebugSnapshot = `Linha ${req.fc} encontrada mas células vazias/inválidas.\nCélulas: ${Array.from(cells).map((c, i) => `#${i}:[${(c.textContent || '').trim().slice(0, 40)}]`).join(' ')}`;
                    continue;
                }

                if (totalBL != null && (totalBL < 0 || totalBL > 20)) {
                    lastDebugSnapshot = `Total BL fora do range (0-20): ${totalBL}`;
                    continue;
                }
                if (pickableBL != null && (pickableBL < 0 || pickableBL > 20)) {
                    lastDebugSnapshot = `Pickable BL fora do range (0-20): ${pickableBL}`;
                    continue;
                }

                const debugInfo = `Headers detectados:\n  Total BL coluna #${tCol}: "${headers[tCol] || '(N/A)'}"\n  Pickable BL coluna #${pCol}: "${headers[pCol] || '(N/A)'}"\n\nLinha do FC ${req.fc} (${cells.length} células):\n${Array.from(cells).map((c, i) => `  #${i}: "${(c.textContent || '').trim().slice(0, 60)}"`).join('\n')}`;
                return finishOK(totalBL, pickableBL, debugInfo);
            }

            await new Promise(r => setTimeout(r, 800));
        }

        // Timeout — diagnóstico completo
        const nt = Array.from(document.querySelectorAll('table'));
        const vt = Array.from(document.querySelectorAll('[role="table"], [role="grid"]'));
        const tableInfos = [...nt, ...vt].slice(0, 5).map((t, i) => {
            const isVirtual = t.tagName !== 'TABLE';
            const rowCount = t.querySelectorAll('tr, [role="row"]').length;
            const head = t.querySelector('tr, [role="row"]');
            return `[${isVirtual ? 'virtual' : 'native'} #${i}] ${rowCount} linhas, primeira: "${(head?.textContent || '').trim().slice(0, 200)}"`;
        }).join('\n\n');

        finishFail(
            `Timeout: tabela do Ledger para ${req.fc} não respondeu em ${LEDGER_FETCH_TIMEOUT_MS / 1000}s.`,
            `URL: ${location.href}\n<table>: ${nt.length} · virtual: ${vt.length}\nDOM total: ${document.querySelectorAll('*').length} elementos\n${lastDebugSnapshot ? '\n--- última pista ---\n' + lastDebugSnapshot + '\n' : ''}\n--- todas as tabelas ---\n${tableInfos || '(nenhuma tabela encontrada — talvez SPA ainda carregando ou sem permissão)'}`
        );
    }

    // ─────────────────────────────────────────────────────────────────────
    // 4d2. TCAP DASHBOARD SNIFFER — modo descoberta
    // Monkey-patch fetch + XHR no na.tcap.global-transportation-services.a2z.com
    // pra registrar TODAS as requisições que a SPA faz. Útil pra descobrir
    // os endpoints reais quando os chutes documentados (do spec) não batem.
    // ─────────────────────────────────────────────────────────────────────
    function isTcapDashboardPage() {
        const h = location.hostname;
        return /(^|\.)tcap\.global-transportation-services\.a2z\.com$/i.test(h);
    }

    const SNIFFER_KEY = 'tcap_sniffer_capture_v1';

    function isSnifferActive() {
        try { return GM_getValue('tcap_sniffer_enabled', '') === '1'; }
        catch { return false; }
    }

    function installTcapSniffer() {
        if (window.__tcapSnifferInstalled) return;
        window.__tcapSnifferInstalled = true;

        const captures = [];
        const limit = 100;

        const record = (entry) => {
            captures.push(entry);
            if (captures.length > limit) captures.shift();
            try { GM_setValue(SNIFFER_KEY, JSON.stringify(captures)); } catch {}
        };

        // Patch fetch
        const origFetch = window.fetch;
        window.fetch = async function (...args) {
            const [input, init] = args;
            const url = typeof input === 'string' ? input : input.url;
            const method = (init?.method || (typeof input !== 'string' ? input.method : null) || 'GET').toUpperCase();
            const startedAt = Date.now();
            const entry = { kind: 'fetch', method, url, startedAt };
            try {
                const res = await origFetch.apply(this, args);
                entry.status = res.status;
                entry.contentType = res.headers.get('content-type') || '';
                entry.duration = Date.now() - startedAt;
                try {
                    const clone = res.clone();
                    const txt = await clone.text();
                    entry.bodySample = txt.slice(0, 600);
                } catch {}
                record(entry);
                return res;
            } catch (e) {
                entry.error = String(e);
                record(entry);
                throw e;
            }
        };

        // Patch XHR
        const origOpen = XMLHttpRequest.prototype.open;
        const origSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function (method, url) {
            this.__tcapSnif = { kind: 'xhr', method: (method || 'GET').toUpperCase(), url, startedAt: Date.now() };
            return origOpen.apply(this, arguments);
        };
        XMLHttpRequest.prototype.send = function () {
            const meta = this.__tcapSnif;
            if (meta) {
                this.addEventListener('loadend', () => {
                    meta.status = this.status;
                    meta.duration = Date.now() - meta.startedAt;
                    meta.contentType = this.getResponseHeader('content-type') || '';
                    try {
                        const t = this.responseType;
                        if (!t || t === 'text' || t === '') {
                            meta.bodySample = (this.responseText || '').slice(0, 600);
                        }
                    } catch {}
                    record(meta);
                });
            }
            return origSend.apply(this, arguments);
        };

        // Banner indicando sniffer ativo
        const banner = document.createElement('div');
        banner.id = 'tcap-sniffer-banner';
        banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483646;background:#856404;color:#fff;padding:8px 16px;font:600 13px system-ui;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.3)';
        banner.textContent = '🔍 TCAP Sniffer ativo — navegue normalmente (digite o FC, expanda linhas). Volte ao widget e clique em Debug pra ver as chamadas.';
        document.body.appendChild(banner);

        console.log('[TCAP Sniffer] instalado em', location.hostname);
    }

    function readSnifferCaptures() {
        try { return JSON.parse(GM_getValue(SNIFFER_KEY, '[]')) || []; }
        catch { return []; }
    }

    function clearSnifferCaptures() {
        try { GM_setValue(SNIFFER_KEY, '[]'); } catch {}
    }

    // ─────────────────────────────────────────────────────────────────────
    // 4f. CLOUDWATCH WORKER — só roda em observe.aka.amazon.com
    // Lê BL Target do DOM e responde via GM_setValue (handshake também via storage).
    // ─────────────────────────────────────────────────────────────────────
    function isCloudWatchPage() {
        return location.hostname === 'observe.aka.amazon.com';
    }

    function readActiveGamblerRequest() {
        try {
            const raw = GM_getValue('tcap_active_gambler_request', '');
            if (!raw) return null;
            const req = JSON.parse(raw);
            if (!req || !req.handshakeKey) return null;
            if (req.expiresAt && Date.now() > req.expiresAt) return null;
            return req;
        } catch { return null; }
    }

    // Procura o valor "[last: X.XX] TargetBacklogLevel" varrendo o DOM inteiro.
    // PRIORIDADE GLOBAL por confiança do padrão — testa todos elementos com pattern 1
    // antes de cair pra pattern 2. Evita falso positivo (ex: "5" do "GRU5" no título).
    function searchTargetBacklogInDOM(fc) {
        const TARGET = 'TargetBacklogLevel';

        // Patterns em ordem decrescente de confiança.
        // Os 3 primeiros são estritos (formato real visto no SVG do CloudWatch).
        // O genérico fica isolado pra ser usado SÓ como último recurso.
        const strictPatterns = [
            { name: 'bracket-last-before',  re: /\[last[:\s]*([\d.]+)[^\]]*\]\s*TargetBacklogLevel/i },
            { name: 'bracket-last-after',   re: /TargetBacklogLevel\s*\[last[:\s]*([\d.]+)/i },
            { name: 'paren-last-before',    re: /\(last[:\s]*([\d.]+)[^)]*\)\s*TargetBacklogLevel/i },
        ];
        const looseFallback = { name: 'loose-near', re: /TargetBacklogLevel[^0-9]{1,40}([\d.]+)/i };

        // Sanity: BL Target real do Gambler costuma ficar entre 0.05 e 1.0 (dias).
        // Wikis internas confirmam: ARS=0.17, TNS=0.32, casos extremos vão até ~1.0.
        // Apertar pra rejeitar números do tipo "5" (do FC name) ou inteiros sem ponto.
        const isPlausibleBLTarget = (v) => {
            if (typeof v !== 'number' || isNaN(v)) return false;
            if (v <= 0 || v >= 2) return false;
            // Rejeita se o número casa com qualquer dígito do FC (proteção contra GRU5→5)
            if (fc && new RegExp(`(?:^|\\D)${v}(?:\\D|$)`).test(fc)) return false;
            return true;
        };

        const all = document.querySelectorAll('*');
        const allMatches = [];

        // Passada 1: todos elementos × patterns estritos. Para no primeiro válido.
        for (const { name: pName, re } of strictPatterns) {
            for (const el of all) {
                const txt = (el.textContent || '').trim();
                if (txt.length === 0 || txt.length > 1000) continue;
                if (!txt.includes(TARGET)) continue;
                const m = txt.match(re);
                if (!m || !m[1]) continue;
                const v = parseFloat(m[1]);
                if (!isPlausibleBLTarget(v)) {
                    allMatches.push({ value: v, snippet: txt.slice(0, 200), tag: el.tagName, pattern: pName, rejected: 'sanity' });
                    continue;
                }
                allMatches.push({ value: v, snippet: txt.slice(0, 200), tag: el.tagName, pattern: pName, rejected: null });
            }
            // Se algum pattern estrito bateu com valor válido, usa ele
            const valid = allMatches.find(x => x.pattern === pName && !x.rejected);
            if (valid) return { hits: allMatches, picked: valid };
        }

        // Passada 2: SÓ se NENHUM padrão estrito encontrou nada — fallback genérico
        // mais frouxo. É o último recurso e tem maior chance de falso positivo.
        for (const el of all) {
            const txt = (el.textContent || '').trim();
            if (txt.length === 0 || txt.length > 1000) continue;
            if (!txt.includes(TARGET)) continue;
            const m = txt.match(looseFallback.re);
            if (!m || !m[1]) continue;
            const v = parseFloat(m[1]);
            if (!isPlausibleBLTarget(v)) {
                allMatches.push({ value: v, snippet: txt.slice(0, 200), tag: el.tagName, pattern: looseFallback.name, rejected: 'sanity' });
                continue;
            }
            allMatches.push({ value: v, snippet: txt.slice(0, 200), tag: el.tagName, pattern: looseFallback.name, rejected: null });
        }
        const validLoose = allMatches.find(x => !x.rejected);
        return { hits: allMatches, picked: validLoose || null };
    }

    function makeWorkerOverlay() {
        const ov = document.createElement('div');
        ov.id = 'tcap-worker-overlay';
        ov.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#232f3e;color:#fff;padding:16px 22px;font:600 14px/1.4 system-ui;box-shadow:0 4px 12px rgba(0,0,0,.4);max-height:50vh;overflow:auto';
        document.body.appendChild(ov);
        return ov;
    }

    async function runCloudWatchWorker() {
        const req = readActiveGamblerRequest();
        if (!req) {
            console.log('[TCAP Worker] Nenhuma request ativa — navegação normal.');
            return;
        }

        console.log('[TCAP Worker] CloudWatch worker ativo:', req);
        const overlay = makeWorkerOverlay();
        overlay.innerHTML = `🔄 <strong>TCAP Helper Worker</strong> — capturando BL Target para <strong>${req.fc}</strong>${req.debug ? ' <span style="color:#ffc107">(DEBUG MODE)</span>' : ''}<br><span style="font-weight:400;font-size:12px">aguardando o gráfico CloudWatch renderizar…</span>`;

        const respond = (payload) => {
            GM_setValue(req.handshakeKey, payload);
        };

        const finishOK = (value, allMatches, pickedPattern) => {
            respond({ value });
            overlay.style.background = '#155724';
            // Defesa em profundidade: o snippet vem cru do DOM do CloudWatch (label de
            // gráfico, hover etc.). Mesmo confiável é injetado por terceiros — escape.
            const matchesHtml = allMatches.map(m =>
                `[${escapeHtml(String(m.tag))}] valor=${m.value} • pattern=${escapeHtml(String(m.pattern))}${m.rejected ? ' • REJEITADO(' + escapeHtml(String(m.rejected)) + ')' : ' ✓'}\n  → "${escapeHtml(String(m.snippet || ''))}"`
            ).join('\n\n');
            overlay.innerHTML = `✅ <strong>BL Target = ${value}</strong> capturado para <strong>${escapeHtml(String(req.fc))}</strong> via <code>${escapeHtml(String(pickedPattern))}</code>` +
                (req.debug
                    ? `<br><br><strong>Todos os matches encontrados (${allMatches.length}):</strong><pre style="font:11px monospace;white-space:pre-wrap;max-height:30vh;overflow:auto">${matchesHtml}</pre><br><em>Debug ativo — aba mantida aberta. Feche manualmente.</em>`
                    : '<br><span style="font-weight:400;font-size:12px">fechando aba…</span>');
            if (!req.debug) setTimeout(() => window.close(), 1500);
        };

        const finishFail = (msg, debugInfo) => {
            respond({ error: msg, debugInfo });
            overlay.style.background = '#721c24';
            overlay.innerHTML = `❌ <strong>${msg}</strong>` +
                (debugInfo
                    ? `<br><br><strong>O que o worker viu:</strong><pre style="font:11px monospace;white-space:pre-wrap;max-height:35vh;overflow:auto">${debugInfo}</pre>`
                    : '');
            if (!req.debug) setTimeout(() => window.close(), 5000);
        };

        const startedAt = Date.now();
        const deadline = startedAt + GAMBLER_FETCH_TIMEOUT_MS - 5000;

        while (Date.now() < deadline) {
            const elapsed = Math.round((Date.now() - startedAt) / 1000);
            overlay.querySelector('span').textContent = `aguardando… ${elapsed}s decorridos. DOM: ${document.querySelectorAll('*').length} elementos.`;

            const result = searchTargetBacklogInDOM(req.fc);
            if (result.picked) {
                return finishOK(result.picked.value, result.hits, result.picked.pattern);
            }
            await new Promise(r => setTimeout(r, 800));
        }

        // Timeout — coleta diagnóstico do que estava no DOM
        const allTargetMentions = Array.from(document.querySelectorAll('*'))
            .filter(el => /target.*backlog|backloglevel/i.test(el.textContent || ''))
            .slice(0, 10)
            .map(el => {
                const t = (el.textContent || '').trim();
                return `[${el.tagName}${el.className ? '.' + (typeof el.className === 'string' ? el.className.slice(0, 30) : 'svg') : ''}] ${t.slice(0, 200)}`;
            })
            .join('\n\n');

        const lastMentions = allTargetMentions || '(nenhum elemento com "TargetBacklog" no texto)';
        const url = location.href;
        const titleEl = document.title;

        finishFail(
            `Não foi possível ler TargetBacklogLevel em ${GAMBLER_FETCH_TIMEOUT_MS / 1000}s.`,
            `URL: ${url}\nTítulo da página: ${titleEl}\nElementos DOM: ${document.querySelectorAll('*').length}\n\n--- elementos com "TargetBacklog" ---\n${lastMentions}`
        );
    }

    // ─────────────────────────────────────────────────────────────────────
    // 5. MATRIZ DE DECISÃO — ordem do SOP, primeiro NÃO ESCALAR encerra
    // ─────────────────────────────────────────────────────────────────────
    function avaliar(s) {
        const passos = [
            {
                n: 1,
                label: `Total BL > ${SOP.TOTAL_BL_THRESHOLD}?`,
                missing: s.totalBL == null,
                ok: s.totalBL != null && s.totalBL > SOP.TOTAL_BL_THRESHOLD,
                falhaDiagnostico: 'Demanda total baixa — pickable baixo é reflexo de pouca entrada, não de TCAP.',
            },
            {
                n: 2,
                label: 'Pickable < BL Target (Gambler)?',
                missing: s.pickableBL == null || s.blTarget == null,
                ok: s.pickableBL != null && s.blTarget != null && s.pickableBL < s.blTarget,
                falhaDiagnostico: 'FC fluindo normalmente — pickable acima ou igual ao target.',
            },
            {
                n: 3,
                label: 'Volume nas próx. 2h NÃO equilibra?',
                missing: s.volume2hReleasable == null || s.constrainedUnits == null,
                // SOP: se volume agendado equilibra, NÃO ESCALAR. "ok" pra escalar é volume2h < volume preso.
                ok: s.volume2hReleasable != null && s.constrainedUnits != null
                    && s.volume2hReleasable < s.constrainedUnits,
                falhaDiagnostico: 'Volume liberável nas próx. 2h cobre o pickable preso — sistema vai se corrigir sozinho.',
            },
            {
                n: 4,
                label: `≥ ${SOP.TEMPO_HABIL_HORAS}h antes do CPT?`,
                missing: s.tempoAteCPTMin == null,
                ok: s.tempoAteCPTMin != null && s.tempoAteCPTMin >= SOP.TEMPO_HABIL_HORAS * 60,
                falhaDiagnostico: 'Sem tempo hábil para Transportes negociar — registre o miss via RODEO.',
            },
            {
                n: 5,
                label: 'Causa raiz é "Capacity Not Available"?',
                missing: !s.reasonCode,
                ok: typeof s.reasonCode === 'string'
                    && /capacit(y|y)?notavailable/i.test(s.reasonCode.replace(/\s+/g, '')),
                falhaDiagnostico: 'Outra root cause — registre o miss via RODEO destacando a causa raiz.',
            },
        ];

        const pendentes = passos.filter(p => p.missing);
        if (pendentes.length) return { veredito: 'PENDENTE', passos, pendentes };

        const primeiroFalho = passos.find(p => !p.ok);
        if (primeiroFalho) return {
            veredito: 'NAO_ESCALAR',
            passos,
            motivo: `Falhou no passo ${primeiroFalho.n}: ${primeiroFalho.falhaDiagnostico}`,
        };

        return { veredito: 'ESCALAR', passos };
    }

    // ─────────────────────────────────────────────────────────────────────
    // 6. TEMPLATES SLACK — fiéis às tabelas 5 e 6 do SOP
    // ─────────────────────────────────────────────────────────────────────
    const fmt    = v => v == null ? '[X.XX]' : Number(v).toFixed(2);
    const fmtInt = v => v == null ? '[XXXX]' : String(Math.round(v));
    const atOr   = a => a ? (a.startsWith('@') ? a : '@' + a) : '[@alias responsável]';
const OWNER_MAP = { 'azul_br': 'Air', 'logbr': '3P', 'ectbr': '3P', 'texbr': '3P', 'dialogo_br': '3P', 'jadbr': '3P', 'tlog': '3P', 'dominalog_br': '3P', };

const ATS_SHIPMETHOD_MAP = { 'AMTRAN_BR': 'MM', 'AMTRAN_DS_BR_NEXT1': 'MM', 'AMTRAN_DS_BR_NEXT2': 'MM', 'AZUL_BR_CARGO': 'Air', 'AZUL_BR_ECOMMERCE': 'Air', 'LATAM_BR_CARGO': 'Air', 'GOL_BR_CARGO': 'Air', 'DOMINALOG_BR_STD': '3P', 'TEXBR_EXPRESS': '3P', 'TEXBR_EXPRESS_GROUND': '3P', 'JADBR_STD': '3P', 'LOGBR_STD': '3P', 'ECTBR_PAC': '3P', 'DIALOGO_BR_STD': '3P', 'FAVORITA_BR_STD': '3P', 'TLOG_HB_STD': '3P', };

const AMZL_SHIPMETHOD_MAP = { 'AMZL_BR_NEXT': 'AMZL', 'AMZL_BR_SAME': 'AMZL', 'AMZL_BR_SSD': 'SSD', };

function getOwnerFromLane(subcategoryId, shipMethod) { if (OWNER_MAP[subcategoryId]) return OWNER_MAP[subcategoryId]; if (subcategoryId === 'ats_sort_center') { if (!shipMethod || shipMethod === 'UNKNOWN') return 'SortCenters'; return ATS_SHIPMETHOD_MAP[shipMethod] || '3P'; } if (subcategoryId === 'final_mile_amzl') { if (!shipMethod) return 'AMZL'; return AMZL_SHIPMETHOD_MAP[shipMethod] || 'AMZL'; } return '3P'; }

function ownerToCallout(owner) { if (owner === 'MM') return 'MIDDLE MILE'; if (owner === 'Air') return 'AIR'; if (owner === '3P') return '3PL'; if (owner === 'AMZL') return 'LAST MILE'; if (owner === 'SSD') return 'LAST MILE SSD'; if (owner === 'SortCenters') return 'MIDDLE MILE'; return '3PL'; }
function templateCaso1(s) {

// Regra dos 50%: subcategorias
    let ofensores = []; if (s.subCategoryAll && s.subCategoryAll.length > 0) { const totalUnits = s.subCategoryAll.reduce((sum, x) => sum + x.units, 0); const threshold = totalUnits * 0.5; let acumulado = 0; for (const sub of s.subCategoryAll) { ofensores.push(sub); acumulado += sub.units; if (acumulado >= threshold) break; } } else if (s.shipMethod) { ofensores = [{ name: s.shipMethod, units: s.volumeShipMethod, id: '' }]; }

const shipMethodLabel = ofensores.map(o => o.name).join(' + ') || s.shipMethod || '[XXXX]'; const shipMethodUnits = ofensores.reduce((sum, o) => sum + (o.units || 0), 0) || s.volumeShipMethod;

// CALLOUT baseado nas subcategorias + shipMethod das lanes

    let calloutParts = [];
    for (const sub of ofensores) {
        const subId = sub.id || sub.name.toLowerCase().replace(/\s+/g, '_');
        const lanesDestaSub = (s.sortCodesWithCPTs || []).filter(l => l.subcategoryId === subId);

        if (lanesDestaSub.length > 0) {
            // Ordena TODAS as lanes por volume (maior primeiro)
            const lanesSorted = [...lanesDestaSub].sort((a, b) => (b.totalUnits || 0) - (a.totalUnits || 0));
            const totalLaneUnits = lanesSorted.reduce((sum, l) => sum + (l.totalUnits || 0), 0);
            const laneThreshold = totalLaneUnits * 0.5;

            // Aplica regra dos 50%
            let acumulado = 0;
            for (const lane of lanesSorted) {
                // CAPACITY só se aplica a ATS Sort Center com destino UNKNOWN
                if ((!lane.label || lane.label === 'UNKNOWN') && subId === 'ats_sort_center') {
                    const tag = 'CAPACITY ' + (lane.originNode || '?');
                    if (!calloutParts.includes(tag)) calloutParts.push(tag);
                } else {
                    // Para todos os outros casos (inclusive AMZL com UNKNOWN),
                    // usa o owner normal baseado no subId + shipMethod
                    const owner = getOwnerFromLane(subId, lane.shipMethod);
                    const tipo  = ownerToCallout(owner);
                    if (!calloutParts.includes(tipo)) calloutParts.push(tipo);
                }
                acumulado += (lane.totalUnits || 0);
                if (acumulado >= laneThreshold) break;
            }
        } else {
            const owner = getOwnerFromLane(subId, null);
            const tipo  = ownerToCallout(owner);
            if (!calloutParts.includes(tipo)) calloutParts.push(tipo);
        }
    }
    const calloutStr = calloutParts.length > 0 ? ' | CALLOUT ' + calloutParts.join(' & ') : '';






// Monta blocos de ofensores com suas lanes (regra dos 50% + limite 3)
    let ofensorBlocks = ''; for (let i = 0; i < ofensores.length; i++) { const sub = ofensores[i]; const subId = sub.id || sub.name.toLowerCase().replace(/\s+/g, '_'); const label = i === 0 ? '/ Maior Ofensor: ' : '/ Maior Ofensor_' + (i + 1) + ': '; ofensorBlocks += label + sub.name + ' (' + fmtInt(sub.units) + ' un.)';

const lanesDestaSub = (s.sortCodesWithCPTs || []).filter(l => l.subcategoryId === subId); if (lanesDestaSub.length > 0) { const totalLaneUnits = lanesDestaSub.reduce((sum, l) => sum + l.totalUnits, 0); const laneThreshold = totalLaneUnits * 0.5; let laneAcumulado = 0; let topLanes = []; for (const lane of lanesDestaSub) { topLanes.push(lane); laneAcumulado += lane.totalUnits; if (laneAcumulado >= laneThreshold || topLanes.length >= 3) break; } for (const lane of topLanes) { const origin = lane.originNode || ''; const dest = lane.label || ''; const arrow = (origin && dest) ? '→' : ''; const sm = lane.shipMethod ? ' [' + lane.shipMethod + ']' : ''; const cptDate = lane.cpt ? new Date(lane.cpt) : null; const cptStr = cptDate && !isNaN(cptDate) ? ' CPT ' + String(cptDate.getDate()).padStart(2,'0') + '/' + String(cptDate.getMonth()+1).padStart(2,'0') + ' ' + String(cptDate.getHours()).padStart(2,'0') + ':' + String(cptDate.getMinutes()).padStart(2,'0') : ''; ofensorBlocks += ' • ' + origin + arrow + dest + sm + cptStr + ' [' + fmtInt(lane.totalUnits) + ' un.]'; } } else { ofensorBlocks += ' • [lanes não disponíveis]'; } if (i < ofensores.length - 1) ofensorBlocks += ' '; }

return [ 'Help Needed -- ' + (s.fc || '[FC]') + calloutStr, '/ Total Backlog: ' + fmt(s.totalBL), '/ Pickable Backlog: ' + fmt(s.pickableBL), '/ Volume represado: ' + fmtInt(s.constrainedUnits) + ' unidades (TCAP Dash)', '/ Root Cause: ' + (s.reasonCode || 'CapacityNotAvailable'), ofensorBlocks, ].join(' '); }



    // sugerirTemplate — usa os sinais coletados para indicar qual dos dois templates
    // o operador deve postar. NÃO é decisão automática: o widget mostra os dois e
    // marca o sugerido em verde, com a justificativa para o operador validar.
    //
    // Lógica baseada no SOP TCAP Escalation v2.0:
    //   - Caso 1 (Processing Risk) = liberar volume evitando perda de capacidade do FC.
    //     Característica: foco no agregado do FC (capacidade de turno), sem CPT específico crítico.
    //   - Caso 2 (Quality Risk)    = salvar um CPT específico de Late Slam ou CE Miss.
    //     Característica: existe um CPT identificado em risco e o release projetado é DEPOIS dele.
    //
    // Sinais que orientam a decisão (em ordem decrescente de força):
    //   1. Release projetado > CPT at Risk      → Caso 2 forte (Quality Risk garantido se ninguém atuar)
    //   2. CPT at Risk preenchido + release "All Pickups Constrained" → Caso 2 forte (sem janela de salvação)
    //   3. Concentração ≥70% no top sort code   → Caso 2 (problema de uma lane específica, não do FC)
    //   4. Volume baixo (<50 un.) e concentrado → Caso 2 (não é problema agregado de capacidade)
    //   5. Volume alto (>500 un.) espalhado     → Caso 1 (capacidade agregada do FC em risco)
    //   6. Total BL muito acima de 0.35 (>0.6)  → Caso 1 reforçado (FC realmente backlogado)
    //
    // Retorna: { suggested: 'caso1'|'caso2', confidence: 'alta'|'media'|'baixa', reasons: [strings] }
  

    // ─────────────────────────────────────────────────────────────────────
    // 7. UI — widget flutuante
    // ─────────────────────────────────────────────────────────────────────
    function injectStyles() {
        GM_addStyle(`
            #tcap-fab{position:fixed;right:16px;bottom:16px;z-index:2147483645;
                background:#232f3e;color:#fff;border:none;border-radius:50%;
                width:56px;height:56px;font:700 11px/1 system-ui;cursor:pointer;
                box-shadow:0 4px 14px rgba(0,0,0,.3);transition:transform .15s}
            #tcap-fab:hover{transform:scale(1.08)}
            #tcap-panel{position:fixed;right:16px;bottom:84px;z-index:2147483645;
                width:400px;max-height:82vh;overflow:auto;background:#fff;
                border:1px solid #d5dbdb;border-radius:10px;padding:14px;
                font:13px/1.4 system-ui,-apple-system,sans-serif;color:#16191f;
                box-shadow:0 8px 28px rgba(0,0,0,.2);display:none}
            #tcap-panel.show{display:block}
            #tcap-panel h3{margin:0 0 10px;font-size:14px;color:#232f3e;
                display:flex;justify-content:space-between;align-items:center}
            #tcap-panel h3 small{font:400 11px/1 system-ui;color:#6c757d}
            #tcap-panel label{display:block;margin:8px 0 2px;font-weight:600;font-size:11px;color:#495057}
            #tcap-panel input,#tcap-panel select{width:100%;padding:5px 7px;
                border:1px solid #d5dbdb;border-radius:4px;font:inherit;box-sizing:border-box}
            #tcap-panel button{background:#ff9900;border:none;color:#16191f;
                padding:7px 12px;border-radius:4px;cursor:pointer;font-weight:600;
                font-size:12px;margin-top:8px}
            #tcap-panel button:hover{background:#ffb84d}
            #tcap-panel button.secondary{background:#eaeded}
            #tcap-panel button.secondary:hover{background:#d5dbdb}
            #tcap-panel button.danger{background:#fbe9e9;color:#721c24}
            #tcap-panel button:disabled{opacity:.5;cursor:not-allowed}
            #tcap-panel .row{display:flex;gap:6px}
            #tcap-panel .row > *{flex:1}
            #tcap-panel .verdict{margin-top:12px;padding:10px;border-radius:6px;
                font-weight:700;text-align:center}
            #tcap-panel .verdict.escalar{background:#d4edda;color:#155724}
            #tcap-panel .verdict.nao{background:#f8d7da;color:#721c24}
            #tcap-panel .verdict.pendente{background:#fff3cd;color:#856404}
            #tcap-panel pre{background:#f6f6f6;padding:8px;border-radius:4px;
                white-space:pre-wrap;word-break:break-word;font-size:12px;margin-top:6px}
            #tcap-panel ul.passos{padding-left:18px;margin:6px 0;font-size:12px}
            #tcap-panel ul.passos li.ok{color:#155724}
            #tcap-panel ul.passos li.fail{color:#721c24}
            #tcap-panel ul.passos li.pend{color:#856404}
            #tcap-panel hr{border:none;border-top:1px solid #eaeded;margin:12px 0}
            #tcap-panel .collect-row{display:flex;align-items:center;gap:8px;margin:4px 0;font-size:12px}
            #tcap-panel .collect-status{font-size:10px;color:#6c757d;font-style:italic}
        `);
    }

    function buildPanel() {
        const fab = document.createElement('button');
        fab.id = 'tcap-fab';
        fab.textContent = 'TCAP';
        fab.title = 'TCAP Escalation Helper';
        document.body.appendChild(fab);

        const panel = document.createElement('div');
        panel.id = 'tcap-panel';
        const fcOptions = Object.keys(FC_CONFIG).map(fc => `<option value="${fc}">${fc}</option>`).join('');
        panel.innerHTML = `
            <h3>TCAP Escalation Helper <small>v${HELPER_VERSION}</small></h3>

            <div class="row">
                <div>
                    <label>FC</label>
                    <select id="th-fc">
                        <option value="">— escolha —</option>
                        ${fcOptions}
                    </select>
                </div>
                <div>
                    <label>Alias responsável</label>
                    <input id="th-alias" placeholder="@fulano">
                </div>
            </div>

            <hr>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                <strong style="font-size:12px">Coleta automática</strong>
                <button id="th-collect-all" style="background:#0c5394;color:#fff;font-size:13px;padding:8px 16px" title="Coleta de todas as fontes (RODEO, Ledger, TCAP Dash, ATROPS, Gambler) em paralelo. Roda automaticamente quando o FC muda. Shift+click = forçar refresh sem cache.">🚀 Coletar tudo</button>
            </div>
            <div id="th-collect-status" class="collect-status">Pronto.</div>

            <details style="margin-top:8px">
                <summary style="cursor:pointer;font-size:11px;color:#6c757d">Coletar fontes individualmente / debug</summary>
                <div id="th-collect-individual" style="display:flex;gap:4px;flex-wrap:wrap;margin-top:6px">
                    <button id="th-collect-rodeo" class="secondary" title="Coleta volume TCAP, ship method, sort code e CPT do RODEO. Default: 4 buckets (NonPickable + HardCapped, onde está o volume real do BR). Shift+click = STRICT (só os 2 NonPickable do SOP literal — diagnóstico).">📥 RODEO</button>
                    <button id="th-collect-ledger" class="secondary" title="Captura Total BL e Pickable BL via Ledger (abre aba auxiliar). Cache 5min. Shift+click=forçar refresh. Alt+click=modo debug.">📊 Ledger</button>
                    <button id="th-collect-tcap" class="secondary" title="Captura Vol 2h liberável via TCAP Dashboard. Cache 5min. Shift+click=forçar. Alt+click=debug (mostra todas colunas pra você identificar a certa).">⏱️ TCAP Dash</button>
                    <button id="th-collect-atrops" class="secondary" title="Baixa CSV gzipado do ATROPS, captura Release previsto (NextAvailableTime mais cedo) e valida Reason Code. Cache 5min. Shift+click=forçar.">📦 ATROPS</button>
                    <button id="th-collect-gambler" class="secondary" title="Captura BL Target via CloudWatch (abre aba auxiliar). Cache 24h. Shift+click=forçar refresh. Alt+click=modo debug (aba não fecha).">🎯 Gambler</button>
                    <button id="th-debug" class="secondary" title="Mostrar headers e amostra do CSV do RODEO">🔍 Debug RODEO</button>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:6px;padding-top:6px;border-top:1px dashed #eaeded">
                    <span style="font-size:11px;color:#6c757d">Descobrir endpoints (TCAP Dash):</span>
                    <button id="th-sniffer" class="secondary" style="font-size:11px;padding:4px 8px" title="Ativa interceptador no TCAP Dashboard pra capturar URLs reais que a SPA chama. Útil quando API HTTP retorna null.">🕵️ Sniffer</button>
                </div>
            </details>

            <hr>

            <label>1. Total Backlog (LEDGER)</label>
            <input id="th-totalBL" type="number" step="0.01" placeholder="ex: 1.20">

            <div class="row">
                <div>
                    <label>2a. Pickable BL</label>
                    <input id="th-pickableBL" type="number" step="0.01">
                </div>
                <div>
                    <label>2b. BL Target (Gambler)</label>
                    <input id="th-blTarget" type="number" step="0.01">
                </div>
            </div>

            <div class="row">
                <div>
                    <label>3a. Vol. 2h liberável (TCAP Dash)</label>
                    <input id="th-volume2h" type="number" placeholder="unidades">
                </div>
                <div>
                    <label>3b. Vol. preso TCAP (RODEO)</label>
                    <input id="th-constrained" type="number" placeholder="unidades">
                </div>
            </div>

            <label>4. Tempo até CPT mais próximo (TCAP Dash)</label>
            <input id="th-tempoCPT" type="number" placeholder="ex: 180">

            <label>5. Reason code (ATROPS)</label>
            <input id="th-reason" placeholder="CapacityNotAvailable">

            <hr>
            <strong style="font-size:12px">Dados do template</strong>

            <div class="row">
                <div>
                    <label>Ship Method (Caso 1)</label>
                    <input id="th-shipMethod" placeholder="AMZL">
                </div>
                <div>
                    <label>Vol. Ship Method</label>
                    <input id="th-volSM" type="number">
                </div>
            </div>

            <div class="row">
                <div>
                    <label>Sort-code (Caso 2)</label>
                    <input id="th-sortCode">
                </div>
                <div>
                    <label>Vol. Sort-code</label>
                    <input id="th-volSC" type="number">
                </div>
            </div>

            <div class="row">
                <div>
                    <label>CPT at Risk</label>
                    <input id="th-cptRisk" placeholder="14:30">
                </div>
                <div>
                    <label>Release previsto</label>
                    <input id="th-release" placeholder="16:00">
                </div>
            </div>

            <div class="row" style="margin-top:8px">
                <button id="th-evaluate">Avaliar</button>
                <button id="th-reset" class="secondary danger">Reset</button>
            </div>

            <div id="th-result"></div>
        `;
        document.body.appendChild(panel);

        fab.addEventListener('click', () => panel.classList.toggle('show'));
        document.getElementById('th-evaluate').addEventListener('click', onEvaluate);
        document.getElementById('th-reset').addEventListener('click', onReset);
        document.getElementById('th-collect-all').addEventListener('click', onCollectAll);
        document.getElementById('th-collect-rodeo').addEventListener('click', onCollectRodeo);
        document.getElementById('th-collect-ledger').addEventListener('click', onCollectLedger);
        document.getElementById('th-collect-tcap').addEventListener('click', onCollectTcapDashboard);
        document.getElementById('th-collect-atrops').addEventListener('click', onCollectAtrops);
        document.getElementById('th-collect-gambler').addEventListener('click', onCollectGambler);
        document.getElementById('th-debug').addEventListener('click', onDebug);
        document.getElementById('th-sniffer').addEventListener('click', onSniffer);
        document.getElementById('th-fc').addEventListener('change', onFcChange);

        hydrateForm(loadState());
    }

    // Mapeamento campo → input id
    const FIELD_INPUT = {
        fc: 'th-fc', aliasResponsavel: 'th-alias',
        totalBL: 'th-totalBL', pickableBL: 'th-pickableBL', blTarget: 'th-blTarget',
        volume2hReleasable: 'th-volume2h', constrainedUnits: 'th-constrained',
        tempoAteCPTMin: 'th-tempoCPT', reasonCode: 'th-reason',
        shipMethod: 'th-shipMethod', volumeShipMethod: 'th-volSM',
        sortCode: 'th-sortCode', volumeSortCode: 'th-volSC',
        cptAtRisk: 'th-cptRisk', releasePrevisto: 'th-release',
    };

    function hydrateForm(s) {
        for (const f in FIELD_INPUT) {
            const el = document.getElementById(FIELD_INPUT[f]);
            if (el && s[f] != null && s[f] !== '') el.value = s[f];
        }
        // Auto-popular BL Target da config se houver
        if (s.fc && FC_CONFIG[s.fc]?.blTarget && !s.blTarget) {
            document.getElementById('th-blTarget').value = FC_CONFIG[s.fc].blTarget;
        }
    }

    function readForm() {
        const s = loadState();
        const numericFields = ['totalBL','pickableBL','blTarget','volume2hReleasable','constrainedUnits','tempoAteCPTMin','volumeShipMethod','volumeSortCode'];
        for (const f in FIELD_INPUT) {
            const el = document.getElementById(FIELD_INPUT[f]);
            if (!el) continue;
            const v = (el.value || '').trim();
            if (v === '') { s[f] = null; continue; }
            s[f] = numericFields.includes(f) ? (isNaN(+v) ? null : +v) : v;
        }
        if (s.fc && s.blTarget == null && FC_CONFIG[s.fc]?.blTarget) {
            s.blTarget = FC_CONFIG[s.fc].blTarget;
        }
        saveState(s);
        return s;
    }

    // Token de geração — protege contra coletas obsoletas. Quando o usuário muda
    // de FC duas vezes rápido, a primeira coleta (em andamento) deve ser descartada
    // ao escrever no estado. mergeState verifica `state.fc` antes de aplicar; aqui
    // adicionamos uma checagem explícita do FC alvo no momento do término.
    let collectGeneration = 0;

    function onFcChange() {
        const s = readForm();
        // Pré-popular BL Target conforme nova FC (config estático, instantâneo)
        if (FC_CONFIG[s.fc]?.blTarget) {
            document.getElementById('th-blTarget').value = FC_CONFIG[s.fc].blTarget;
        }
        // Disparar coleta completa automaticamente quando o operador troca de FC
        // — economiza 5 cliques. Sem cache forçado: aproveita coletas recentes.
        if (s.fc) {
            onCollectAll({ shiftKey: false, altKey: false, _auto: true });
        }
    }

    // coletarTudo — orquestra os 5 coletores em paralelo via Promise.allSettled.
    // Retorna agregado de status por fonte para a UI mostrar resumo coeso.
    // - allSettled em vez de all: uma fonte falhar (ex: Gambler com Midway)
    //   não pode invalidar as outras 4 que rodaram OK
    // - cada coletor já chama mergeState internamente — não há race entre eles
    // - generation token descarta resultados se o operador trocou de FC no meio
    async function coletarTudo(fc, { force = false } = {}) {
        const myGen = ++collectGeneration;

        // Lança as 5 promises de uma vez. Cada uma tem caching próprio (5min ou 24h),
        // então em coleta automática (force=false) é tipicamente rápido.
        const tasks = [
            { name: 'RODEO',     promise: Collectors.rodeo(fc, { strict: false }) },
            { name: 'Ledger',    promise: Collectors.ledger(fc, { force }) },
            { name: 'TCAP Dash', promise: Collectors.tcapDashboard(fc, { force }) },
            { name: 'ATROPS',    promise: Collectors.atrops(fc, { force }) },
            { name: 'Gambler',   promise: Collectors.gambler(fc, { force }) },
        ];
        const settled = await Promise.allSettled(tasks.map(t => t.promise));

        // Operador trocou de FC enquanto coletava — descarta resultados
        if (myGen !== collectGeneration) {
            return { stale: true, fc, results: [] };
        }
        // Operador trocou pra outro FC depois do início mas não disparou outra coleta
        // (ex: limpou o select). Confirma a partir do estado atual.
        const currentFc = (loadState().fc || '').trim();
        if (currentFc && currentFc !== fc) {
            return { stale: true, fc, results: [] };
        }

        // Mapeia para resumo. Cada coletor já fez mergeState quando teve sucesso.
        // Aqui só montamos o relatório pra UI.
        const results = tasks.map((t, i) => {
            const s = settled[i];
            return {
                name: t.name,
                ok: s.status === 'fulfilled',
                value: s.status === 'fulfilled' ? s.value : null,
                error: s.status === 'rejected' ? (s.reason && s.reason.message) || String(s.reason) : null,
            };
        });

        // Os coletores RODEO/Ledger/Gambler/ATROPS escrevem no estado via mergeState
        // dentro dos handlers de UI (onCollectRodeo etc.) — quando chamados aqui
        // direto via Collectors.X, os mergeState dos handlers NÃO rodam. Por isso
        // replicamos a lógica de patch aqui, num único merge final por fonte.
        const finalPatch = {};
        for (const r of results) {
            if (!r.ok || !r.value) continue;
            switch (r.name) {
                case 'RODEO': {
                    const v = r.value;
                    if (v.totalConstrainedUnits != null) finalPatch.constrainedUnits = v.totalConstrainedUnits;
                    if (v.tempoAteCPTMin != null && finalPatch.tempoAteCPTMin == null) {finalPatch.tempoAteCPTMin = v.tempoAteCPTMin;}
                    if (v.sortCodeAvailable != null)     finalPatch.sortCodeAvailable = v.sortCodeAvailable;
                    if (v.groupingFieldName)             finalPatch.groupingFieldName = v.groupingFieldName;
                    if (v.topShipMethod) {
                        finalPatch.shipMethod       = v.topShipMethod.name;
                        finalPatch.volumeShipMethod = v.topShipMethod.units;
                    }
                    if (v.topGrouping) {
                        finalPatch.sortCode       = v.topGrouping.name;
                        finalPatch.volumeSortCode = v.topGrouping.units;
                    }
                    if (v.topCPT && v.topCPT.date && finalPatch.cptAtRisk == null) {
                        const hh = String(v.topCPT.date.getHours()).padStart(2, '0');
                        const mm = String(v.topCPT.date.getMinutes()).padStart(2, '0');
                        finalPatch.cptAtRisk = `${hh}:${mm}`;
                        finalPatch.volumeCPT = v.topCPT.units;
                    }
                    if (v.sortCodesWithCPTs && v.sortCodesWithCPTs.length > 0) {
                        finalPatch.sortCodesWithCPTs = v.sortCodesWithCPTs;
                    }
                    finalPatch.lastCollect = { source: 'COLETA-TUDO', at: Date.now() };
                    break;
                }
                case 'Ledger': {
                    if (r.value.totalBL != null)    finalPatch.totalBL    = r.value.totalBL;
                    if (r.value.pickableBL != null) finalPatch.pickableBL = r.value.pickableBL;
                    break;
                }

case 'TCAP Dash': { const v = r.value; if (v.vol2h != null) finalPatch.volume2hReleasable = v.vol2h;
                   if (v.reasonCode?.units) finalPatch.constrainedUnits = v.reasonCode.units;

// Nível 1: Root Cause
                   if (v.reasonCode?.name) finalPatch.reasonCode = v.reasonCode.name;

// Nível 2: Sub-category — salva lista completa ordenada pra regra dos 50%
                   if (v.subCategoryBreakdown?.all) { finalPatch.subCategoryAll = v.subCategoryBreakdown.all; finalPatch.shipMethod = v.subCategoryBreakdown.top.name; finalPatch.volumeShipMethod = v.subCategoryBreakdown.top.units; }

/// Nível 3: Lanes de TODAS as subcategorias dos 50%

if (v.laneBreakdown?.all?.length > 0) {
    const allLanes = v.laneBreakdown.all;
    const agora = Date.now();
    const LIMITE_MIN = SOP.TEMPO_HABIL_HORAS * 60; // 120 minutos

    // PASSO 1: Filtrar apenas lanes cujo CPT ainda tem >= 2h de antecedência
    const lanesEscalaveis = allLanes.filter(lane => {
        if (!lane.cpt) return false;
        const cptDate = new Date(lane.cpt);
        if (isNaN(cptDate.getTime())) return false;
        const minutosAteCPT = (cptDate.getTime() - agora) / 60000;
        return minutosAteCPT >= LIMITE_MIN;
    });

    // PASSO 2: Ordenar por volume (mais volumosa primeiro)
    lanesEscalaveis.sort((a, b) => (b.tcapUnits || 0) - (a.tcapUnits || 0));

    // PASSO 3: Pegar a mais volumosa entre as escaláveis
    const topLane = lanesEscalaveis[0] || null;

    if (topLane) {
        finalPatch.sortCode = topLane.destination
            || topLane.shippingLane
            || topLane.sortCode;
        finalPatch.volumeSortCode = topLane.tcapUnits;

        const cptDate = new Date(topLane.cpt);
        finalPatch.tempoAteCPTMin = Math.round(
            (cptDate.getTime() - agora) / 60000
        );
        finalPatch.cptAtRisk =
            String(cptDate.getHours()).padStart(2, '0') + ':' +
            String(cptDate.getMinutes()).padStart(2, '0');
        finalPatch.volumeCPT = topLane.tcapUnits;
    } else {
        // Nenhuma lane tem >= 2h até o CPT → não é escalável
        finalPatch.tempoAteCPTMin = 0;
    }

    // Manter todas as lanes para visibilidade no template
    finalPatch.sortCodesWithCPTs = allLanes.map(lane => ({
        label: lane.destination
            || (lane.carrierDeliveryArea && lane.carrierDeliveryArea !== ''
                ? lane.carrierDeliveryArea : null)
            || lane.shippingLane
            || lane.sortCode
            || 'UNKNOWN',
        originNode:   lane.originNode,
        shipMethod:   lane.shipMethod,
        cpt:          lane.cpt,
        cap:          lane.cap,
        totalUnits:   lane.tcapUnits,
        subcategoryId: lane.subcategoryId || null,
 }));   // ← ));  fecha o objeto, fecha o .map(), e o ponto-e-vírgula
}          // ← fecha o if (v.laneBreakdown?.all?.length > 0)
break;     // ← fecha o case 'TCAP Dash'
}

                case 'ATROPS': {
                    const v = r.value;
                    if (v.releasePrevisto)      finalPatch.releasePrevisto = v.releasePrevisto;
                    else if (v.allPickupsConstrained) finalPatch.releasePrevisto = 'All Pickups Constrained';
                    // Reason code: TCAP Dash é autoritativo; ATROPS só preenche se TCAP Dash não populou
                    if (v.topReasonCode && !finalPatch.reasonCode && !loadState().reasonCode) {
                        finalPatch.reasonCode = v.topReasonCode.name;
                    }
                    break;
                }
                case 'Gambler': {
                    if (r.value.blTarget != null) finalPatch.blTarget = r.value.blTarget;
                    break;
                }
            }
        }

        const merged = mergeState(finalPatch);
        hydrateForm(merged);

        return { stale: false, fc, results };
    }

    async function onCollectAll(ev) {
        const s = readForm();
        if (!s.fc) {
            // Não alerta em modo automático (operador acabou de limpar FC)
            if (!ev || !ev._auto) alert('Selecione um FC primeiro.');
            return;
        }
        const force = !!(ev && ev.shiftKey);
        const status = document.getElementById('th-collect-status');
        const btnAll = document.getElementById('th-collect-all');
        const individualBtns = document.querySelectorAll('#th-collect-individual button');

        // Disabilita TODOS os botões durante a coleta. Evita usuário disparar
        // RODEO sozinho enquanto Coleta Tudo está em andamento (race garantida).
        btnAll.disabled = true;
        const originalLabel = btnAll.textContent;
        individualBtns.forEach(b => b.disabled = true);

        const tagAuto = (ev && ev._auto) ? ' (auto)' : '';
        const tagForce = force ? ' [SEM CACHE]' : '';
        status.innerHTML = `🔄 ${s.fc}: coletando RODEO + Ledger + TCAP Dash + ATROPS + Gambler em paralelo…${tagAuto}${tagForce}`;
        btnAll.textContent = '⏳ Coletando...';

        try {
            const out = await coletarTudo(s.fc, { force });
            if (out.stale) {
                status.innerHTML = `⏭️ ${s.fc}: coleta descartada (FC mudou no meio).`;
                return;
            }

            const oks   = out.results.filter(r => r.ok);
            const fails = out.results.filter(r => !r.ok);

            // Status resumido. Verde se tudo OK, amarelo se parcial.
            const okList   = oks.map(r => `✅${r.name}`).join(' · ');
            const failList = fails.map(r => `❌${r.name}`).join(' · ');
            const tone = fails.length === 0 ? '#155724' : (oks.length === 0 ? '#721c24' : '#856404');
            status.innerHTML = `<span style="color:${tone}"><strong>${s.fc}</strong>: ${okList}${fails.length ? ' · ' + failList : ''}</span>`;

            // Detalhes das falhas no painel de resultado pro operador inspecionar
            if (fails.length > 0) {
                const failHtml = fails.map(f =>
                    `<li><strong>${escapeHtml(f.name)}</strong>: ${escapeHtml(String(f.error || 'erro desconhecido'))}</li>`
                ).join('');
                document.getElementById('th-result').innerHTML = `
                    <hr>
                    <strong style="font-size:13px;color:#856404">⚠️ Coleta parcial — ${oks.length}/${out.results.length} fontes OK</strong>
                    <ul style="font-size:12px;line-height:1.5;padding-left:18px;margin:6px 0">${failHtml}</ul>
                    <p style="font-size:11px;color:#495057;margin:6px 0">
                        💡 Tente coletar individualmente a fonte com falha (botão dentro de "Coletar fontes individualmente / debug")
                        — alguns coletores têm modo debug (Alt+click) que mostra mais detalhes.
                    </p>
                `;
            } else {
                // Limpa painel residual de coletas anteriores
                const out2 = document.getElementById('th-result');
                if (out2.innerHTML.includes('Coleta parcial') || out2.innerHTML.includes('Diagnóstico') || out2.innerHTML.includes('zero volume')) {
                    out2.innerHTML = '';
                }
            }

            CommonFunctions.showToast(
                `${s.fc}: ${oks.length}/${out.results.length} fontes coletadas${tagAuto}`,
                fails.length === 0 ? '#155724' : '#856404'
            );

            // Auto-avaliação após coleta completa: se matriz já fecha em ESCALAR/NAO_ESCALAR,
            // mostra resultado direto. Operador clica Avaliar manualmente se quiser refazer.
            if (oks.length === out.results.length) {
                onEvaluate();
            }
        } catch (e) {
            console.error('[TCAP] Erro coletarTudo:', e);
            status.innerHTML = `❌ ${s.fc}: ${escapeHtml(String(e.message || e))}`;
            CommonFunctions.showToast(`Falha coleta tudo: ${e.message || e}`, '#721c24');
        } finally {
            btnAll.disabled = false;
            btnAll.textContent = originalLabel;
            individualBtns.forEach(b => b.disabled = false);
        }
    }

   async function onCollectRodeo(ev) {
    const s = readForm();
    if (!s.fc) { alert('Selecione um FC primeiro.'); return; }

    const strict = ev && ev.shiftKey;
    const status = document.getElementById('th-collect-status');
    const btn    = document.getElementById('th-collect-rodeo');
    btn.disabled = true;
    status.textContent = strict
        ? `🔄 Coletando RODEO ${s.fc} (modo STRICT — só NonPickable do SOP literal)...`
        : `🔄 Coletando RODEO ${s.fc}...`;

    try {
        const r = await Collectors.rodeo(s.fc, { strict });
        if (r.totalConstrainedUnits === 0) {
            const wpListHtml = r.queriedWorkpools.map(w => `<code>${w}</code>`).join(', ');
            const tryAgainHint = strict
                ? `<br><br><strong>Você está em modo STRICT.</strong> O texto literal do SOP usa só <code>NonPickable</code> mas no BR esses buckets vêm vazios. <a href="#" id="th-rodeo-default">Clique aqui</a> para refazer no modo padrão (4 buckets, inclui <code>HardCapped</code> onde o volume TCAP real do BR aparece).`
                : `<br><br><strong>Possíveis razões:</strong>
                   <ul style="font-size:11px;line-height:1.5;padding-left:18px;margin:4px 0">
                       <li>FC saudável agora — sem volume TCAP, não escalar (cenário válido do SOP)</li>
                       <li>FC errado ou janela ExSD fora do range (consulta cobre agora-2d até agora+24h)</li>
                   </ul>`;

            status.innerHTML = `✅ ${s.fc}: nenhum shipment TCAP-constrained ${strict ? '<strong>(STRICT)</strong>' : ''}.`;
            document.getElementById('th-result').innerHTML = `
                <hr>
                <strong style="font-size:13px">📊 RODEO ${s.fc} — zero volume TCAP</strong>
                <p style="font-size:12px;margin:6px 0">
                    Workpools consultados: ${wpListHtml}<br>
                    Linhas no CSV: <strong>0</strong>
                </p>
                ${tryAgainHint}
                <details style="margin-top:8px;font-size:11px">
                    <summary style="cursor:pointer;color:#0c5394">URL chamada</summary>
                    <pre style="font-size:10px;word-break:break-all">${escapeHtml((r.debug && r.debug.url) || '')}</pre>
                </details>
            `;
            if (strict) {
                document.getElementById('th-rodeo-default')?.addEventListener('click', (e) => {
                    e.preventDefault();
                    onCollectRodeo({ shiftKey: false });
                });
            }
            CommonFunctions.showToast(`${s.fc}: sem volume TCAP no momento`, '#155724');
        } else {
            const patch = {
                constrainedUnits: r.totalConstrainedUnits,
                tempoAteCPTMin:   r.tempoAteCPTMin,
                sortCodeAvailable: r.sortCodeAvailable,
                groupingFieldName: r.groupingFieldName,
                lastCollect: { source: 'RODEO', at: Date.now(), summary: r },
            };
            if (r.topShipMethod) {
                patch.shipMethod       = r.topShipMethod.name;
                patch.volumeShipMethod = r.topShipMethod.units;
            }
            if (r.topGrouping) {
                patch.sortCode       = r.topGrouping.name;
                patch.volumeSortCode = r.topGrouping.units;
            }
            if (r.topCPT && r.topCPT.date) {
                const hh = String(r.topCPT.date.getHours()).padStart(2, '0');
                const mm = String(r.topCPT.date.getMinutes()).padStart(2, '0');
                patch.cptAtRisk = `${hh}:${mm}`;
                patch.volumeCPT = r.topCPT.units;
            }

            // NOVO: Salvar sortCodesWithCPTs no state
            if (r.sortCodesWithCPTs && r.sortCodesWithCPTs.length > 0) {
                patch.sortCodesWithCPTs = r.sortCodesWithCPTs;
            }

            const merged = mergeState(patch);
            hydrateForm(merged);
            Object.assign(s, merged);

            document.getElementById('th-result').innerHTML = '';

            const fallbackWarning = r.sortCodeAvailable
                ? ''
                : ` ⚠️ Sort Code ausente — usando ${r.groupingFieldName}.`;
            const strictTag = strict
                ? ' <span style="color:#856404">(STRICT — só NonPickable)</span>'
                : '';

            status.innerHTML =
                `✅ ${s.fc}: ${r.totalConstrainedUnits} un. TCAP, CPT ${s.cptAtRisk} (${r.tempoAteCPTMin}min), ship ${escapeHtml(s.shipMethod)}=${s.volumeShipMethod}u.${strictTag}` +
                (fallbackWarning ? `<br><span style="color:#856404">${fallbackWarning} <a href="#" id="th-howto-sortcode" style="color:#0c5394">como habilitar?</a></span>` : '');

            if (!r.sortCodeAvailable) {
                document.getElementById('th-howto-sortcode')?.addEventListener('click', (e) => {
                    e.preventDefault();
                    showSortCodeHelp();
                });
            }

            CommonFunctions.showToast(`RODEO ${s.fc}: ${r.totalConstrainedUnits} un. TCAP`, '#0c5394');
        }
    } catch (e) {
        console.error('[TCAP] Erro RODEO:', e);
        status.textContent = `❌ Erro: ${e.message || e}`;
        CommonFunctions.showToast(`Falha ao coletar RODEO: ${e.message || e}`, '#721c24');
    } finally {
        btn.disabled = false;
    }
}

    function showSortCodeHelp() {
        const out = document.getElementById('th-result');
        out.innerHTML = `
            <hr>
            <strong style="font-size:13px">Como habilitar a coluna Sort Code no RODEO</strong>
            <ol style="font-size:12px;line-height:1.6;padding-left:20px;margin:8px 0">
                <li>Abra o RODEO do FC, ex: <code>rodeo-iad.amazon.com/${escapeHtml((loadState().fc) || 'GRU5')}/ExSD</code></li>
                <li>Clique no botão <strong>Options</strong> (canto superior da tela)</li>
                <li>Marque a checkbox <strong>Sort Code</strong> na lista de colunas</li>
                <li>Clique em <strong>Save</strong></li>
                <li>Volte aqui e clique em <strong>📥 Coletar do RODEO</strong> de novo</li>
            </ol>
            <p style="font-size:12px;color:#495057;margin:8px 0">
                A escolha de colunas fica salva no seu usuário do RODEO e vale pra todos os FCs.
                Enquanto não habilitar, o helper agrupa o Caso 2 por <strong>${escapeHtml(loadState().groupingFieldName || 'process path')}</strong> como aproximação.
            </p>
            <button id="th-help-back" class="secondary">Voltar</button>
        `;
        document.getElementById('th-help-back').addEventListener('click', () => {
            out.innerHTML = '';
        });
    }

    async function onCollectLedger(ev) {
        const s = readForm();
        if (!s.fc) { alert('Selecione um FC primeiro.'); return; }

        const force = ev && ev.shiftKey;
        const debug = ev && ev.altKey;
        const status = document.getElementById('th-collect-status');
        const btn    = document.getElementById('th-collect-ledger');

        btn.disabled = true;
        if (debug) {
            status.innerHTML = `🐞 ${s.fc}: <strong>DEBUG MODE</strong> — aba Ledger abrirá e ficará aberta.`;
        } else if (force) {
            status.textContent = `🔄 ${s.fc}: capturando Total BL + Pickable BL via Ledger (sem cache)...`;
        } else {
            status.textContent = `🔄 ${s.fc}: Total BL + Pickable BL...`;
        }

        try {
            const r = await Collectors.ledger(s.fc, { force, debug });
            // Patch isolado — só Total BL e Pickable BL. Evita race com outros coletores.
            const patch = {};
            if (r.totalBL != null) patch.totalBL = r.totalBL;
            if (r.pickableBL != null) patch.pickableBL = r.pickableBL;
            mergeState(patch);
            if (r.totalBL != null) document.getElementById('th-totalBL').value = r.totalBL;
            if (r.pickableBL != null) document.getElementById('th-pickableBL').value = r.pickableBL;

            const ageStr = r.source === 'cache'
                ? ` (cache, ${Math.round(r.age / 60000)}min — Shift+click p/ forçar)`
                : ' (Ledger)';
            const tBL = r.totalBL != null ? `<strong>${r.totalBL}</strong>` : '<em>n/d</em>';
            const pBL = r.pickableBL != null ? `<strong>${r.pickableBL}</strong>` : '<em>n/d</em>';
            status.innerHTML = `✅ ${s.fc}: Total BL = ${tBL}, Pickable BL = ${pBL}${ageStr}`;
            CommonFunctions.showToast(`Ledger ${s.fc}: T=${r.totalBL} P=${r.pickableBL}`, '#0c5394');

            // Limpar painel de resultado se tivesse algo antigo
            const out = document.getElementById('th-result');
            if (out.innerHTML.includes('zero volume') || out.innerHTML.includes('Diagnóstico')) {
                out.innerHTML = '';
            }
        } catch (e) {
            console.error('[TCAP] Erro Ledger:', e);
            status.textContent = `❌ Ledger: ${e.message || e}`;
            if (e.debugInfo) {
                document.getElementById('th-result').innerHTML = `
                    <hr>
                    <strong style="font-size:13px;color:#721c24">🐞 Diagnóstico Ledger</strong>
                    <p style="font-size:12px;margin:6px 0">A aba do Ledger abriu mas o helper não localizou os dados de ${s.fc}.</p>
                    <pre style="font-size:11px;background:#f6f6f6;padding:8px;border-radius:4px;max-height:40vh;overflow:auto">${escapeHtml(e.debugInfo)}</pre>
                    <p style="font-size:12px;margin:8px 0;color:#495057">
                        💡 Tira print desse diagnóstico e me manda. Ou clica em <strong>📊 Ledger</strong> com <kbd>Alt</kbd> — a aba ficará aberta com overlay informativo.
                    </p>`;
            } else {
                document.getElementById('th-result').innerHTML = `
                    <hr>
                    <p style="font-size:12px;color:#495057">
                        💡 Tente novamente segurando <kbd>Alt</kbd> no clique do botão Ledger. Modo debug não fecha a aba e mostra overlay.
                    </p>`;
            }
            CommonFunctions.showToast(`Falha Ledger: ${e.message || e}`, '#721c24');
        } finally {
            btn.disabled = false;
        }
    }

    async function onCollectTcapDashboard(ev) {
        const s = readForm();
        if (!s.fc) { alert('Selecione um FC primeiro.'); return; }

        const force = ev && ev.shiftKey;
        const debug = ev && ev.altKey;
        const status = document.getElementById('th-collect-status');
        const btn    = document.getElementById('th-collect-tcap');

        btn.disabled = true;
        if (debug) {
            status.innerHTML = `🐞 ${s.fc}: <strong>DEBUG MODE</strong> — aba TCAP Dashboard abrirá e ficará aberta com dump de colunas.`;
        } else if (force) {
            status.textContent = `🔄 ${s.fc}: capturando Vol 2h via TCAP Dashboard (sem cache)...`;
        } else {
            status.textContent = `🔄 ${s.fc}: Vol 2h liberável...`;
        }

        try {
            const r = await Collectors.tcapDashboard(s.fc, { force, debug });
            const patch = {};
            if (r.vol2h != null) {
                patch.volume2hReleasable = r.vol2h;
                document.getElementById('th-volume2h').value = r.vol2h;
            }
            // Auto-preenche reason code (critério 5 da matriz) quando o dashboard
            // tem o painel "TCAP Root Cause" renderizado. Se não tiver, fica do jeito
            // que estava (manual ou de coleta anterior).
            if (r.reasonCode && r.reasonCode.name) {
                patch.reasonCode = r.reasonCode.name;
                document.getElementById('th-reason').value = r.reasonCode.name;
            }
            // SOP Passo 3.2: ship method oficial do callout vem do TCAP Dash, não do RODEO.
            // Sobrescreve o que o RODEO trouxe (RODEO traz SLA detalhado tipo AMZL_BR_NEXT;
            // SOP usa carrier agregado tipo "Final Mile AMZL").
            if (r.carrierBreakdown && r.carrierBreakdown.top) {
                patch.shipMethod = r.carrierBreakdown.top.name;
                patch.volumeShipMethod = r.carrierBreakdown.top.units;
                document.getElementById('th-shipMethod').value = r.carrierBreakdown.top.name;
                document.getElementById('th-volSM').value = r.carrierBreakdown.top.units;
            }
            mergeState(patch);

            const ageStr = r.source === 'cache'
                ? ` (cache, ${Math.round(r.age / 60000)}min — Shift+click p/ forçar)`
                : ' (TCAP Dash)';
            const reasonExtra = r.reasonCode
                ? `, Top Reason: <strong>${escapeHtml(r.reasonCode.name)}</strong> (${r.reasonCode.units} un.)`
                : ' <span style="color:#856404">⚠️ Reason code não encontrado no DOM</span>';
            const carrierExtra = r.carrierBreakdown && r.carrierBreakdown.top
                ? `<br>Top Carrier (SOP): <strong>${escapeHtml(r.carrierBreakdown.top.name)}</strong> = ${r.carrierBreakdown.top.units} un.`
                : (r.reasonCode && r.reasonCode.name === 'CapacityNotAvailable'
                    ? `<br><span style="color:#856404">⚠️ Carriers não capturados — usando Ship Method do RODEO. <a href="#" id="th-tcap-altdebug" style="color:#0c5394">[Alt+click pra debug]</a></span>`
                    : '');
            status.innerHTML = `✅ ${s.fc}: Vol 2h = <strong>${r.vol2h}</strong> un.${reasonExtra}${ageStr}${carrierExtra}`;
            CommonFunctions.showToast(`TCAP Dash ${s.fc}: ${r.vol2h} un. liberáveis em 2h`, '#0c5394');

            // Limpar painel residual
            const out = document.getElementById('th-result');
            if (out.innerHTML.includes('zero volume') || out.innerHTML.includes('Diagnóstico')) {
                out.innerHTML = '';
            }

            // Se algum campo crítico veio null/undefined, mostrar debugInfo no painel
            // pra usuário capturar print e ajudar identificar nomes reais dos campos.
            const partialFailure = (r.vol2h == null || !r.reasonCode);
            if (partialFailure && r.debugInfo) {
                document.getElementById('th-result').innerHTML = `
                    <hr>
                    <strong style="font-size:13px;color:#856404">⚠️ Captura parcial — payload do TCAP API recebido mas alguns campos não bateram</strong>
                    <p style="font-size:12px;margin:6px 0">Vol 2h: <strong>${r.vol2h ?? 'null'}</strong> · Reason: <strong>${escapeHtml(String(r.reasonCode?.name ?? 'undefined'))}</strong> · Carrier: <strong>${escapeHtml(String(r.carrierBreakdown?.top?.name ?? 'undefined'))}</strong></p>
                    <p style="font-size:12px;margin:6px 0;color:#495057">Log dos endpoints (me manda esse texto pra eu ajustar nomes de campo):</p>
                    <pre style="font-size:10px;background:#f6f6f6;padding:8px;border-radius:4px;max-height:50vh;overflow:auto;white-space:pre-wrap">${escapeHtml(r.debugInfo)}</pre>
                `;
            }
        } catch (e) {
            console.error('[TCAP] Erro TCAP Dashboard:', e);
            status.textContent = `❌ TCAP Dash: ${e.message || e}`;
            if (e.debugInfo) {
                document.getElementById('th-result').innerHTML = `
                    <hr>
                    <strong style="font-size:13px;color:#721c24">🐞 Diagnóstico TCAP Dashboard</strong>
                    <p style="font-size:12px;margin:6px 0">A linha do FC foi encontrada mas eu não soube qual coluna tem o "Vol 2h". Olha as colunas abaixo e me diz qual é a certa:</p>
                    <pre style="font-size:11px;background:#f6f6f6;padding:8px;border-radius:4px;max-height:50vh;overflow:auto">${escapeHtml(e.debugInfo)}</pre>
                    <p style="font-size:12px;margin:8px 0;color:#495057">
                        💡 Me manda esse texto completo. Eu adapto o seletor pra travar na coluna certa.
                    </p>`;
            } else {
                document.getElementById('th-result').innerHTML = `
                    <hr>
                    <p style="font-size:12px;color:#495057">
                        💡 Tente novamente segurando <kbd>Alt</kbd> no clique do botão TCAP Dash. Modo debug não fecha a aba.
                    </p>`;
            }
            CommonFunctions.showToast(`Falha TCAP Dash: ${e.message || e}`, '#721c24');
        } finally {
            btn.disabled = false;
        }
    }

    async function onCollectAtrops(ev) {
        const s = readForm();
        if (!s.fc) { alert('Selecione um FC primeiro.'); return; }

        const force = ev && ev.shiftKey;
        const debug = ev && ev.altKey;
        const status = document.getElementById('th-collect-status');
        const btn    = document.getElementById('th-collect-atrops');

        btn.disabled = true;
        if (debug) {
            status.innerHTML = `🐞 ${s.fc}: <strong>DEBUG MODE</strong> — log completo do ATROPS aparecerá abaixo.`;
        } else if (force) {
            status.textContent = `🔄 ${s.fc}: baixando CSV do ATROPS (sem cache)...`;
        } else {
            status.textContent = `🔄 ${s.fc}: ATROPS (Release previsto)...`;
        }

        try {
            const r = await Collectors.atrops(s.fc, { force, debug });

            if (r.constrainedCount === 0) {
                status.innerHTML = `✅ ${s.fc}: ATROPS — sem shipments constrained no momento.`;
                CommonFunctions.showToast(`ATROPS ${s.fc}: zero constrained`, '#155724');
            } else {
                // Patch isolado para ATROPS — só Release previsto e (condicionalmente) reason code.
                const patch = {};
                // Auto-preenche Release previsto (Caso 2 do template)
                if (r.releasePrevisto) {
                    patch.releasePrevisto = r.releasePrevisto;
                    document.getElementById('th-release').value = r.releasePrevisto;
                } else if (r.allPickupsConstrained) {
                    // Capacidade fechada permanente — sem horário previsto. SOP: Caso 2 fica
                    // mais grave — fixar como "All Pickups Constrained" no campo é honesto
                    // pra que o time de Transportes saiba o estado real.
                    patch.releasePrevisto = 'All Pickups Constrained';
                    document.getElementById('th-release').value = 'All Pickups Constrained';
                }
                // Validação cruzada de reason code: TCAP Dash é autoritativo; ATROPS só
                // preenche se TCAP Dash não tiver populado ainda. Releitura do storage
                // pra evitar race com TCAP Dash terminando ao mesmo tempo.
                const currentReasonCode = loadState().reasonCode;
                if (r.topReasonCode && !currentReasonCode) {
                    patch.reasonCode = r.topReasonCode.name;
                    document.getElementById('th-reason').value = r.topReasonCode.name;
                }
                mergeState(patch);

                const ageStr = r.source === 'cache'
                    ? ` (cache, ${Math.round(r.age / 60000)}min — Shift+click p/ forçar)`
                    : ' (ATROPS CSV)';
                const releaseExtra = r.releasePrevisto
                    ? `, Release previsto: <strong>${r.releasePrevisto}</strong>`
                    : (r.allPickupsConstrained
                        ? `, <strong style="color:#856404">⚠️ All Pickups Constrained</strong>`
                        : '');
                const reasonExtra = r.topReasonCode
                    ? `<br>Top Reason (ATROPS): <strong>${escapeHtml(r.topReasonCode.name)}</strong> (${r.topReasonCode.count} shipments)`
                    : '';
                const apcExtra = r.allPickupsConstrainedCount > 0
                    ? `<br><span style="font-size:11px;color:#856404">${r.allPickupsConstrainedCount} shipment(s) com "All Pickups Constrained" (sem release previsto)</span>`
                    : '';
                status.innerHTML = `✅ ${s.fc}: ${r.constrainedCount} shipments constrained${releaseExtra}${ageStr}${reasonExtra}${apcExtra}`;
                CommonFunctions.showToast(`ATROPS ${s.fc}: ${r.constrainedCount} shipments, release ${r.releasePrevisto || 'n/d'}`, '#0c5394');
            }

            // Limpar painel residual
            const out = document.getElementById('th-result');
            if (out.innerHTML.includes('zero volume') || out.innerHTML.includes('Diagnóstico') || out.innerHTML.includes('Captura parcial')) {
                out.innerHTML = '';
            }

            if (debug) {
                document.getElementById('th-result').innerHTML = `
                    <hr>
                    <strong style="font-size:13px">🐞 Debug ATROPS — ${s.fc}</strong>
                    <pre style="font-size:11px;background:#f6f6f6;padding:8px;border-radius:4px;max-height:40vh;overflow:auto">${escapeHtml(r.debugInfo || '(sem info)')}</pre>
                `;
            }
        } catch (e) {
            console.error('[TCAP] Erro ATROPS:', e);
            status.textContent = `❌ ATROPS: ${e.message || e}`;
            if (e.debugInfo) {
                document.getElementById('th-result').innerHTML = `
                    <hr>
                    <strong style="font-size:13px;color:#721c24">🐞 Diagnóstico ATROPS</strong>
                    <pre style="font-size:11px;background:#f6f6f6;padding:8px;border-radius:4px;max-height:40vh;overflow:auto">${escapeHtml(e.debugInfo)}</pre>
                `;
            }
            CommonFunctions.showToast(`Falha ATROPS: ${e.message || e}`, '#721c24');
        } finally {
            btn.disabled = false;
        }
    }

    async function onCollectGambler(ev) {
        const s = readForm();
        if (!s.fc) { alert('Selecione um FC primeiro.'); return; }

        const force = ev && ev.shiftKey;     // Shift+click bypassa cache de 24h
        const debug = ev && ev.altKey;        // Alt+click ativa modo debug (não fecha aba, mostra DOM)
        const status = document.getElementById('th-collect-status');
        const btn    = document.getElementById('th-collect-gambler');

        btn.disabled = true;
        if (debug) {
            status.innerHTML = `🐞 ${s.fc}: <strong>DEBUG MODE</strong> — aba CloudWatch abrirá e ficará aberta. Veja overlay no topo dela.`;
        } else if (force) {
            status.textContent = `🔄 ${s.fc}: capturando BL Target via CloudWatch (sem cache)...`;
        } else {
            status.textContent = `🔄 ${s.fc}: BL Target...`;
        }

        try {
            const r = await Collectors.gambler(s.fc, { force, debug });
            // Patch isolado — só BL Target. Evita race com Ledger/RODEO/etc.
            mergeState({ blTarget: r.blTarget });
            document.getElementById('th-blTarget').value = r.blTarget;

            const ageStr = r.source === 'cache'
                ? ` (cache, ${Math.round(r.age / 60000)}min atrás — Shift+click p/ forçar)`
                : r.source === 'config'
                    ? ' (config — Shift+click p/ buscar valor atual via CloudWatch)'
                    : ' (CloudWatch)';
            status.innerHTML = `✅ ${s.fc}: BL Target = <strong>${r.blTarget}</strong>${ageStr}`;
            CommonFunctions.showToast(`Gambler ${s.fc}: BL Target ${r.blTarget}`, '#0c5394');
        } catch (e) {
            console.error('[TCAP] Erro Gambler:', e);
            status.textContent = `❌ Gambler: ${e.message || e}`;

            // Se vier com debugInfo, renderiza no result panel pra usuário copiar/printar
            if (e.debugInfo) {
                const out = document.getElementById('th-result');
                out.innerHTML = `
                    <hr>
                    <strong style="font-size:13px;color:#721c24">🐞 Diagnóstico Gambler</strong>
                    <p style="font-size:12px;margin:6px 0">A aba do CloudWatch abriu mas não encontrou TargetBacklogLevel. O que ela viu:</p>
                    <pre style="font-size:11px;background:#f6f6f6;padding:8px;border-radius:4px;max-height:40vh;overflow:auto">${escapeHtml(e.debugInfo)}</pre>
                    <p style="font-size:12px;margin:8px 0;color:#495057">
                        💡 <strong>Próximo passo:</strong> tira print desse diagnóstico e me manda. Ou: clica no botão Gambler novamente segurando <kbd>Alt</kbd> — a aba CloudWatch ficará aberta e mostrará overlay com o que rolou.
                    </p>`;
            } else {
                const out = document.getElementById('th-result');
                out.innerHTML = `
                    <hr>
                    <p style="font-size:12px;color:#495057">
                        💡 Tente novamente segurando <kbd>Alt</kbd> no clique do botão Gambler. Modo debug não fecha a aba e mostra overlay com o que rolou — daí você pode tirar print pra mim.
                    </p>`;
            }
            CommonFunctions.showToast(`Falha Gambler: ${e.message || e}`, '#721c24');
        } finally {
            btn.disabled = false;
        }
    }

    function onReset() {
        if (!confirm('Apagar todos os dados coletados (estado + caches Gambler/Ledger/TCAP/ATROPS)?')) return;
        GM_deleteValue(STATE_KEY);
        // Caches dos collectors também precisam ser apagados — senão o próximo
        // RODEO/Ledger/Gambler/ATROPS volta a servir valores velhos sem o operador
        // perceber que está vendo snapshot anterior.
        try { GamblerCache.clear(); }       catch (e) { /* ignore */ }
        try { LedgerCache.clear(); }        catch (e) { /* ignore */ }
        try { TcapDashboardCache.clear(); } catch (e) { /* ignore */ }
        try { AtropsCache.clear(); }        catch (e) { /* ignore */ }
        hydrateForm(blankState());
        document.getElementById('th-result').innerHTML = '';
        document.getElementById('th-collect-status').textContent = 'Pronto. Caches limpos.';
    }

    function onSniffer() {
        const status = document.getElementById('th-collect-status');
        const out = document.getElementById('th-result');

        const captures = readSnifferCaptures();
        const isOn = isSnifferActive();

        if (!isOn) {
            // Liga
            try { GM_setValue('tcap_sniffer_enabled', '1'); } catch {}
            clearSnifferCaptures();
            status.innerHTML = `🕵️ Sniffer LIGADO. Agora abra <a href="${TCAP_DASHBOARD_URL}" target="_blank">o TCAP Dashboard em uma aba nova</a>, navegue como sempre (digite o FC, expanda linhas), depois volte aqui e clique <strong>🕵️ Sniffer</strong> de novo pra ver as URLs.`;
            out.innerHTML = `
                <hr>
                <strong style="font-size:13px">🕵️ Modo Sniffer ATIVO</strong>
                <ol style="font-size:12px;line-height:1.6;padding-left:18px;margin:8px 0;color:#495057">
                    <li>Abra <a href="${TCAP_DASHBOARD_URL}" target="_blank">${TCAP_DASHBOARD_URL}</a> em nova aba</li>
                    <li>Faça tudo que faria normalmente: digitar GRU5 no filtro, clicar na linha, expandir CapacityNotAvailable</li>
                    <li>Banner amarelo no topo da aba do TCAP Dash confirma sniffer ativo</li>
                    <li>Volte aqui e clique <strong>🕵️ Sniffer</strong> de novo — vou listar TODAS as URLs que a SPA chamou</li>
                    <li>Tira print da lista e me manda — em ~30s identifico os endpoints reais</li>
                </ol>
                <button id="th-sniffer-off" class="secondary danger" style="font-size:11px">⏹ Desligar Sniffer</button>
            `;
            document.getElementById('th-sniffer-off')?.addEventListener('click', () => {
                try { GM_setValue('tcap_sniffer_enabled', ''); } catch {}
                clearSnifferCaptures();
                status.textContent = 'Sniffer desligado.';
                out.innerHTML = '';
            });
            CommonFunctions.showToast('Sniffer ligado — abra TCAP Dash agora', '#856404');
        } else {
            // Já está ligado — mostra capturas
            status.textContent = `🕵️ Sniffer ligado. ${captures.length} chamadas capturadas até agora.`;
            if (captures.length === 0) {
                out.innerHTML = `
                    <hr>
                    <strong style="font-size:13px;color:#856404">🕵️ Sniffer ativo, mas nenhuma chamada capturada ainda</strong>
                    <p style="font-size:12px;margin:6px 0">
                        Você abriu o TCAP Dashboard em outra aba? O sniffer só captura quando a SPA do TCAP Dash está aberta numa aba que tem o user-script ativo.
                    </p>
                    <p style="font-size:12px;margin:6px 0">
                        <a href="${TCAP_DASHBOARD_URL}" target="_blank">Abrir TCAP Dashboard agora</a>, digitar GRU5, clicar na linha, e voltar aqui.
                    </p>
                `;
                return;
            }

            // Filtra capturas de XHR/fetch e prioriza JSON
            const apiCalls = captures.filter(c => {
                if (!c.url) return false;
                if (/\.(?:png|jpg|jpeg|gif|svg|css|woff|woff2|ttf|ico)(?:\?|$)/i.test(c.url)) return false;
                if (/google|amazon-adsystem|cloudfront/.test(c.url) && !/global-transportation|tcap/.test(c.url)) return false;
                return true;
            });

            const jsonCalls = apiCalls.filter(c => /json/i.test(c.contentType || '') || /^[\[{]/.test((c.bodySample || '').trim()));
            const otherCalls = apiCalls.filter(c => !jsonCalls.includes(c));

            const renderCall = (c) => {
                const path = c.url.replace(/^https?:\/\/[^/]+/, '');
                const status = c.status || (c.error ? 'ERR' : '?');
                const sample = (c.bodySample || '').slice(0, 200).replace(/\s+/g, ' ');
                return `<div style="margin:4px 0;padding:4px 8px;background:#f6f6f6;border-radius:4px;border-left:3px solid ${status === 200 ? '#28a745' : '#dc3545'}">
                    <strong style="font:600 11px monospace">${c.method} ${status}</strong>
                    <code style="font-size:10px;color:#0c5394;display:block;word-break:break-all">${escapeHtml(path)}</code>
                    ${sample ? `<span style="font-size:10px;color:#495057;display:block;margin-top:2px">↳ ${escapeHtml(sample)}${sample.length >= 200 ? '…' : ''}</span>` : ''}
                </div>`;
            };

            out.innerHTML = `
                <hr>
                <strong style="font-size:13px">🕵️ Sniffer — ${captures.length} chamadas capturadas</strong>
                <p style="font-size:11px;margin:4px 0;color:#6c757d">Tira print disso tudo e me manda. Vou identificar os endpoints da API real.</p>

                <strong style="font-size:12px;display:block;margin-top:8px;color:#155724">📦 JSON / API (${jsonCalls.length})</strong>
                <div style="max-height:30vh;overflow:auto">
                    ${jsonCalls.length ? jsonCalls.map(renderCall).join('') : '<em style="font-size:11px">nenhuma</em>'}
                </div>

                <details style="margin-top:8px">
                    <summary style="cursor:pointer;font-size:12px;color:#0c5394">▸ Outras chamadas (${otherCalls.length})</summary>
                    <div style="max-height:25vh;overflow:auto">
                        ${otherCalls.map(renderCall).join('')}
                    </div>
                </details>

                <div style="display:flex;gap:6px;margin-top:8px">
                    <button id="th-sniffer-clear" class="secondary" style="font-size:11px">🧹 Limpar capturas</button>
                    <button id="th-sniffer-off2" class="secondary danger" style="font-size:11px">⏹ Desligar Sniffer</button>
                </div>
            `;
            document.getElementById('th-sniffer-clear')?.addEventListener('click', () => {
                clearSnifferCaptures();
                onSniffer();
            });
            document.getElementById('th-sniffer-off2')?.addEventListener('click', () => {
                try { GM_setValue('tcap_sniffer_enabled', ''); } catch {}
                clearSnifferCaptures();
                status.textContent = 'Sniffer desligado.';
                out.innerHTML = '';
            });
        }
    }

    async function onDebug() {
        const s = readForm();
        if (!s.fc) { alert('Selecione um FC primeiro.'); return; }

        const status = document.getElementById('th-collect-status');
        const out    = document.getElementById('th-result');
        const btn    = document.getElementById('th-debug');
        btn.disabled = true;
        status.textContent = `🔍 Diagnosticando RODEO ${s.fc}...`;

        try {
            const r = await Collectors.rodeo(s.fc);
            const dbg = r.debug || {};
            const headers = dbg.headers || [];
            const detected = dbg.detectedColumns || {};
            const sample = dbg.sampleRows || [];

            // Procurar nas amostras candidatos a sort code que talvez tenhamos perdido
            const sortCodeCandidates = headers.filter(h =>
                /sort|lane|destination|stack|chute/i.test(h));

            const headersHtml = headers.map(h => {
                const isDetected = Object.values(detected).includes(h);
                const isCandidate = sortCodeCandidates.includes(h);
                const color = isDetected ? '#155724' : (isCandidate ? '#856404' : '#495057');
                const bg = isDetected ? '#d4edda' : (isCandidate ? '#fff3cd' : '#f6f6f6');
                return `<span style="display:inline-block;margin:2px;padding:2px 6px;background:${bg};color:${color};border-radius:3px;font-size:11px">${escapeHtml(h)}</span>`;
            }).join(' ');

            const detectedRows = Object.entries(detected).map(([k, v]) =>
                `<tr><td style="padding:2px 6px"><code>${k}</code></td><td style="padding:2px 6px">${v ? `✅ <code>${escapeHtml(v)}</code>` : '<span style="color:#721c24">❌ não encontrada</span>'}</td></tr>`
            ).join('');

            // Amostra: pegar as 5 colunas mais "interessantes" + qualquer candidato a sort code
            const interestingCols = ['Quantity', 'Units', 'Ship Method', 'Sort Code',
                                     'Expected Ship Date', 'Work Pool', 'Process Path',
                                     'Shipment ID', ...sortCodeCandidates]
                .filter(c => headers.includes(c))
                .slice(0, 8);
            const sampleHtml = sample.length === 0
                ? '<em style="color:#6c757d">Sem linhas — provavelmente nenhum shipment TCAP-constrained agora.</em>'
                : `<table style="font-size:11px;border-collapse:collapse;width:100%;margin-top:4px">
                    <thead><tr style="background:#eaeded">${interestingCols.map(c =>
                        `<th style="padding:3px 6px;border:1px solid #d5dbdb;text-align:left">${escapeHtml(c)}</th>`).join('')}</tr></thead>
                    <tbody>${sample.map(row =>
                        `<tr>${interestingCols.map(c =>
                            `<td style="padding:3px 6px;border:1px solid #d5dbdb">${escapeHtml(row[c] || '')}</td>`).join('')}</tr>`).join('')}</tbody>
                  </table>`;

            const candHtml = sortCodeCandidates.length === 0
                ? '<em style="color:#721c24">Nenhum header com palavra "sort/lane/destination/stack/chute" foi encontrado no CSV. O sort code provavelmente não está nas colunas habilitadas por default.</em>'
                : `<strong>Candidatos a sort code encontrados:</strong> ${sortCodeCandidates.map(c => `<code>${escapeHtml(c)}</code>`).join(', ')}<br>
                   <em style="font-size:11px;color:#155724">Me manda esses nomes que ajusto o findCol() — ou já apareceram em verde acima ✅</em>`;

            out.innerHTML = `
                <hr>
                <strong style="font-size:13px">🔍 Diagnóstico RODEO — ${s.fc}</strong>
                <p style="font-size:12px;margin:6px 0;color:#495057">
                    Total de linhas: <strong>${r.rowCount}</strong> · Headers no CSV: <strong>${headers.length}</strong>
                </p>

                <strong style="font-size:12px">Headers detectados:</strong>
                <p style="font-size:11px;margin:4px 0;color:#6c757d">
                    🟢 verde = mapeado &nbsp; 🟡 amarelo = candidato a sort code &nbsp; cinza = ignorado
                </p>
                <div style="background:#fbfbfb;padding:6px;border-radius:4px;border:1px solid #eaeded">${headersHtml}</div>

                <p style="margin-top:10px;font-size:12px"><strong>Mapeamento atual:</strong></p>
                <table style="font-size:12px;width:100%"><tbody>${detectedRows}</tbody></table>

                <p style="margin-top:10px;font-size:12px">${candHtml}</p>

                <strong style="font-size:12px;display:block;margin-top:10px">Amostra (3 primeiras linhas):</strong>
                ${sampleHtml}

                <details style="margin-top:10px;font-size:11px">
                    <summary style="cursor:pointer;color:#0c5394">URL chamada</summary>
                    <pre style="font-size:10px;word-break:break-all">${escapeHtml(dbg.url || '')}</pre>
                </details>
            `;

            status.textContent = `🔍 Diagnóstico ${s.fc} pronto — veja abaixo.`;
        } catch (e) {
            console.error('[TCAP] Debug erro:', e);
            status.textContent = `❌ Erro debug: ${e.message || e}`;
        } finally {
            btn.disabled = false;
        }
    }

    function onEvaluate() { const s = readForm(); const r = avaliar(s); const out = document.getElementById('th-result');

const passosHtml = '<ul class="passos">' + r.passos.map(p => '<li class="' + (p.missing ? 'pend' : (p.ok ? 'ok' : 'fail')) + '">' + (p.missing ? '⏳' : (p.ok ? '✅' : '❌')) + ' P' + p.n + ': ' + p.label + '</li>').join('') + '</ul>';

if (r.veredito === 'ESCALAR') { const c1 = templateCaso1(s); const c1Html = c1.replace(/(CALLOUT[^<\ ]*)/g, '<strong>$1</strong>');

out.innerHTML = '<div class="verdict escalar">✅ ESCALAR — Callout válido</div>' + passosHtml + '<pre id="th-msg1">' + c1Html + '</pre>' + '<button data-msg="th-msg1">📋 Copiar</button>' + (getSlackWebhookUrl() ? '<button id="th-postslack">🚀 Postar no Slack</button>' : '');

out.querySelectorAll('button[data-msg]').forEach(b => { b.addEventListener('click', () => { const txt = document.getElementById(b.dataset.msg).textContent; GM_setClipboard(txt, 'text'); const original = b.textContent; b.textContent = '✓ Copiado'; setTimeout(() => b.textContent = original, 1500); }); });

const slackBtn = document.getElementById('th-postslack'); if (slackBtn) slackBtn.addEventListener('click', () => onPostSlack(c1));

} else if (r.veredito === 'NAO_ESCALAR') { out.innerHTML = '<div class="verdict nao">❌ NÃO ESCALAR</div>' + '<p style="font-size:12px;color:#721c24;margin:6px 0">' + escapeHtml(r.motivo) + '</p>' + passosHtml; } else { out.innerHTML = '<div class="verdict pendente">⏳ Dados pendentes (' + r.pendentes.length + '/5)</div>' + passosHtml; } }
    async function onPostSlack(c1) { const webhookUrl = getSlackWebhookUrl(); if (!webhookUrl) return; try { await CommonFunctions.gmFetch.post(webhookUrl, JSON.stringify({ text: c1 })); CommonFunctions.showToast('Postado no Slack', '#155724'); } catch (e) { CommonFunctions.showToast('Falha Slack: ' + (e.message || e), '#721c24'); } }

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, c => (
            { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
    }

    // ─────────────────────────────────────────────────────────────────────
    // 8. BOOTSTRAP
    // ─────────────────────────────────────────────────────────────────────
    function init() {
        // Modo Worker: rodando em página auxiliar com handshake — captura dado e fecha
        if (isCloudWatchPage()) {
            runCloudWatchWorker();
            return;
        }
        if (isLedgerPage() && readActiveLedgerRequest()) {
            runLedgerWorker();
            return;
        }
        // Modo Sniffer: na página do TCAP Dashboard, instalar interceptador de fetch/XHR
        // se o usuário ativou no widget. Não precisa de handshake — sniffer só observa.
        if (isTcapDashboardPage() && isSnifferActive()) {
            installTcapSniffer();
            return;
        }

        if (document.getElementById('tcap-fab')) return;
        injectStyles();
        buildPanel();
        console.log(`[TCAP Helper v${HELPER_VERSION}] ativo em`, location.hostname);
    }

    if (document.readyState === 'complete' || document.readyState === 'interactive') init();
    else document.addEventListener('DOMContentLoaded', init);

 })();
