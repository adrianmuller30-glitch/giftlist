/* compare.js – porovnání cen + přesný odkaz do obchodu.
   Funguje na zboží ve vyhledávání i na dárcích v seznamu (vlastním i sdíleném).
   Samostatný doplněk: script.js se nemění. Potřebuje SERPER_KEY v config.js. */
(() => {
    'use strict';

    const CFG = window.APP_CONFIG || {};
    const $ = (s, r = document) => r.querySelector(s);
    const enc = encodeURIComponent;
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const safeUrl = (u) => {
        try { const x = new URL(String(u || '').trim()); return /^https?:$/.test(x.protocol) ? x.href : ''; }
        catch { return ''; }
    };
    const fmt = (p) => Math.round(p).toLocaleString('cs-CZ') + ' Kč';
    const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const letters = (s) => norm(s).replace(/[^a-z0-9]/g, '');
    const isGoogle = (u) => { try { return /(^|\.)google\./.test(new URL(u).hostname); } catch { return false; } };

    function parsePrice(raw) {
        if (raw === null || raw === undefined) return null;
        let s = String(raw).replace(/[\s\u00a0]/g, '').replace(/[^0-9,.]/g, '');
        if (!s) return null;
        const c = s.lastIndexOf(','), d = s.lastIndexOf('.');
        if (c > -1 && d > -1) {
            const dec = Math.max(c, d);
            s = s.slice(0, dec).replace(/[.,]/g, '') + '.' + s.slice(dec + 1);
        } else if (c > -1 || d > -1) {
            const parts = s.split(c > -1 ? ',' : '.');
            s = (parts.length > 2 || parts[parts.length - 1].length === 3) ? parts.join('') : parts.join('.');
        }
        const n = parseFloat(s);
        return Number.isFinite(n) && n > 0 ? n : null;
    }

    const tokens = (s) => norm(s)
        .replace(/(\d)\s+(gb|tb|mb|ml|l|mm|cm|kg|g|w)\b/g, '$1$2')
        .split(/[^a-z0-9]+/).filter((w) => w.length > 1);

    /* ---------- Výběr správných nabídek ---------- */
    const ACC = new Set(['kryt', 'kryty', 'pouzdro', 'pouzdra', 'obal', 'obaly', 'sklo', 'sklicko', 'tvrzene', 'folie',
        'ochranne', 'ochranny', 'ochrana', 'nabijecka', 'nabijeci', 'kabel', 'adapter', 'drzak', 'stojan', 'popruh',
        'remen', 'pasek', 'case', 'cover', 'skin', 'penezenka', 'nahradni', 'hydrogel', 'flip', 'silikonovy', 'silikonove']);
    const VARIANT = new Set(['pro', 'max', 'plus', 'mini', 'air', 'ultra', 'fe', 'lite', 'se']);

    function relevant(tt, offerTitle, min, needNumbers) {
        if (!tt.length) return true;
        const o = new Set(tokens(offerTitle));
        if (needNumbers && tt.filter((t) => /\d/.test(t)).some((t) => !o.has(t))) return false;
        if (needNumbers && [...o].some((t) => VARIANT.has(t) && !tt.includes(t))) return false;
        return tt.filter((t) => o.has(t)).length / tt.length >= min;
    }

    const median = (a) => {
        const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
        return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0;
    };

    function choose(raw, title, anchor) {
        const tt = tokens(title);
        const wantsAcc = tt.some((t) => ACC.has(t));
        const pool = raw.filter((o) => wantsAcc || !tokens(o.title).some((t) => ACC.has(t)));
        const strict = pool.filter((o) => relevant(tt, o.title, 0.6, true));
        const relaxed = pool.filter((o) => relevant(tt, o.title, 0.5, false));
        const base = strict.length ? strict : (relaxed.length ? relaxed : pool);
        const ref = anchor || median(base.map((o) => o.price));
        const okPrice = (o) => !ref || (o.price >= ref * 0.5 && o.price <= ref * 2.2);

        let list = strict.filter(okPrice);
        let note = '';
        if (list.length < 3) {
            const alt = relaxed.filter(okPrice);
            if (alt.length > list.length) { list = alt; note = 'Na úplně stejný model je nabídek málo, přidal jsem i velmi podobné.'; }
        }
        const byShop = new Map();
        list.forEach((o) => {
            const k = norm(o.shop);
            if (!byShop.has(k) || byShop.get(k).price > o.price) byShop.set(k, o);
        });
        return { offers: [...byShop.values()].sort((a, b) => a.price - b.price), note };
    }

    /* ---------- Dotazy na Serper ---------- */
    async function serper(path, body) {
        if (!CFG.SERPER_KEY) throw new Error('NOKEY');
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 15000);
        try {
            const r = await fetch('https://google.serper.dev/' + path, {
                method: 'POST',
                headers: { 'X-API-KEY': CFG.SERPER_KEY, 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: ctl.signal,
            });
            if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
            return await r.json();
        } finally { clearTimeout(timer); }
    }

    const offersCache = new Map();

    async function fetchOffers(title, anchor) {
        const ck = title + '|' + (anchor || '');
        if (offersCache.has(ck)) return offersCache.get(ck);
        const d = await serper('shopping', { q: title.split(/\s+/).slice(0, 10).join(' '), gl: 'cz', hl: 'cs', num: 40 });
        const raw = (d.shopping || [])
            .map((p) => ({ title: p.title || '', shop: p.source || 'e-shop', price: parsePrice(p.price), url: safeUrl(p.link) }))
            .filter((o) => o.price);
        const out = choose(raw, title, anchor);
        offersCache.set(ck, out);
        return out;
    }

    const errorText = (err) => {
        const st = err && err.status;
        if (err && err.message === 'NOKEY') return 'Pro porovnání cen doplň SERPER_KEY do config.js.';
        if (st === 401 || st === 403) return 'Klíč Serperu není platný. Zkontroluj SERPER_KEY v config.js.';
        if (st === 400 || st === 429) return 'Serper odmítl dotaz, pravděpodobně došly kredity nebo limit. Zkus to později.';
        if (err && err.name === 'AbortError') return 'Server dlouho neodpovídal, zkus to prosím znovu.';
        return 'Porovnání cen se nepovedlo. Zkus to za chvíli znovu.';
    };

    /* ---------- Přesný odkaz do obchodu ----------
       Serper u nabídky často vrací jen odkaz přes Google. Proto se stránka produktu
       dohledá přímo na webu daného obchodu. */
    const SHOP_DOMAINS = {
        alza: 'alza.cz', datart: 'datart.cz', czc: 'czc.cz', mall: 'mall.cz', istyle: 'istyle.cz', okay: 'okay.cz',
        mobilpohotovost: 'mp.cz', electroworld: 'electroworld.cz', euronics: 'euronics.cz', tsbohemia: 'tsbohemia.cz',
        kasa: 'kasa.cz', conrad: 'conrad.cz', notino: 'notino.cz', zalando: 'zalando.cz', footshop: 'footshop.cz',
        knihydobrovsky: 'knihydobrovsky.cz', martinus: 'martinus.cz', gymbeam: 'gymbeam.cz', xzone: 'xzone.cz',
        megapixel: 'megapixel.cz', answear: 'answear.cz', adidas: 'adidas.cz', nike: 'nike.com', lego: 'lego.com',
        smarty: 'smarty.cz', mironet: 'mironet.cz', planeo: 'planeo.cz', hej: 'hej.cz', obi: 'obi.cz',
        hornbach: 'hornbach.cz', decathlon: 'decathlon.cz', sportisimo: 'sportisimo.cz', hervis: 'hervis.cz',
        pilulka: 'pilulka.cz', drmax: 'drmax.cz', rohlik: 'rohlik.cz', ikea: 'ikea.com', dyson: 'dyson.cz',
        samsung: 'samsung.com', apple: 'apple.com', sony: 'sony.cz', luxor: 'luxor.cz', bambule: 'bambule.cz',
    };
    const LISTING = /\/(search|hledani|vyhledavani|hledej|kategorie|category)(\/|\?|$)|[?&](q|query|search|text)=/i;

    function shopDomain(shop) {
        const n = letters(shop);
        for (const [k, d] of Object.entries(SHOP_DOMAINS)) if (n.includes(k)) return d;
        return null;
    }

    const resolved = new Map();

    async function resolveShopUrl(o) {
        const ck = letters(o.shop) + '|' + o.title;
        if (resolved.has(ck)) return resolved.get(ck);
        if (!CFG.SERPER_KEY) return null;

        const dom = shopDomain(o.shop);
        const sn = letters(o.shop);
        const stoks = norm(o.shop).split(/[^a-z0-9]+/).filter((t) => t.length >= 4);
        const hostOk = (link) => {
            try {
                const h = new URL(link).hostname.replace(/^www\./, '');
                if (dom) return h === dom || h.endsWith('.' + dom);
                const hl = letters(h);
                return (sn.length > 2 && hl.includes(sn)) || stoks.some((t) => hl.includes(t));
            } catch { return false; }
        };
        const tt = tokens(o.title);
        const queries = dom ? [`${o.title} site:${dom}`, `${o.title} ${dom}`] : [`${o.title} ${o.shop}`];

        let url = null;
        for (const q of queries) {
            const d = await serper('search', { q, gl: 'cz', hl: 'cs', num: 10 });
            const cands = (d.organic || []).filter((c) => c.link && hostOk(c.link) && !LISTING.test(c.link));
            const best = cands.find((c) => relevant(tt, c.title || '', 0.5, true)) || cands[0];
            if (best) { url = safeUrl(best.link); break; }
        }
        resolved.set(ck, url);
        return url;
    }

    const buying = new Set();

    async function buyNow(o) {
        if (!o) return;
        if (o.url && !isGoogle(o.url)) { window.open(o.url, '_blank', 'noopener'); return; }
        const key = letters(o.shop) + '|' + o.title;
        if (buying.has(key)) return;
        buying.add(key);
        // okno se otevře hned při kliknutí (jinak ho prohlížeč zablokuje), adresa se doplní po vyhledání
        const w = window.open('', '_blank');
        if (w) {
            try { w.opener = null; w.document.write('<title>Otevírám obchod…</title><p style="font:16px sans-serif;padding:24px">Hledám stránku produktu v obchodě ' + esc(o.shop) + '…</p>'); } catch { /* nevadí */ }
        }
        let url = null;
        try { url = await resolveShopUrl(o); } catch { /* použije se záložní odkaz */ }
        const target = url || o.url;
        if (url) o.url = url;
        if (w) { if (target) w.location.href = target; else w.close(); }
        else if (target) window.location.href = target;
        buying.delete(key);
    }

    /* ---------- Okno s porovnáním ---------- */
    let shown = [];

    function resultHTML({ offers, note }, fallback) {
        if (!offers.length) {
            return `<p class="cmp-note">Nenašel jsem srovnatelné nabídky. Zkus je vyhledat přímo na porovnávačích:</p>${fallback}`;
        }
        shown = offers.slice(0, 10);
        const min = offers[0].price;
        const max = offers[offers.length - 1].price;
        const avg = offers.reduce((s, o) => s + o.price, 0) / offers.length;
        const save = max - min;
        const pct = max > 0 ? Math.round((save / max) * 100) : 0;
        const best = offers[0];
        const n = offers.length;
        const shops = n === 1 ? 'Našel jsem jen jednu nabídku' : `Porovnáno ${n} ${n < 5 ? 'obchody' : 'obchodů'}`;

        const chips = n > 1 ? `
            <div class="cmp-chips">
                ${save > 0 ? `<span class="cmp-chip good">Ušetříš až ${esc(fmt(save))} (${pct} %)</span>` : ''}
                <span class="cmp-chip">Průměrná cena ${esc(fmt(avg))}</span>
            </div>` : '';

        const bars = offers.map((o, i) => `
            <div class="cmp-bar${i === 0 ? ' best' : ''}">
                <span class="cmp-shop" title="${esc(o.shop)}">${esc(o.shop)}</span>
                <span class="cmp-track"><span class="cmp-fill" style="width:${Math.max(6, Math.round((o.price / max) * 100))}%"></span></span>
                <strong class="cmp-price">${esc(fmt(o.price))}</strong>
            </div>`).join('');

        const rows = shown.map((o, i) => `
            <div class="cmp-offer${i === 0 ? ' best' : ''}">
                <div class="cmp-offer-main">
                    <span class="cmp-offer-shop">${esc(o.shop)}${i === 0 ? ' <span class="cmp-badge">Nejvýhodnější</span>' : ''}</span>
                    <span class="cmp-offer-price">${esc(fmt(o.price))}</span>
                </div>
                <a class="btn btn-secondary btn-sm" href="${esc(o.url || '#')}" data-buy="${i}" target="_blank" rel="noopener noreferrer">Do obchodu <i class="fa-solid fa-arrow-up-right-from-square"></i></a>
            </div>`).join('');

        return `
            <div class="cmp-price-card">
                <div class="cmp-from">${n > 1 ? 'nejlevněji od' : 'cena'}</div>
                <div class="cmp-big">${esc(fmt(min))}</div>
                <div class="cmp-where">v obchodě <strong>${esc(best.shop)}</strong> · ${shops}</div>
                <a class="btn btn-primary btn-block cmp-buy" href="${esc(best.url || '#')}" data-buy="0" target="_blank" rel="noopener noreferrer"><i class="fa-solid fa-cart-shopping"></i> Koupit v ${esc(best.shop)}</a>
                ${chips}
            </div>
            ${n > 1 ? `<h4 class="cmp-h">Ceny v obchodech</h4><div class="cmp-bars">${bars}</div>` : ''}
            <h4 class="cmp-h">Všechny nabídky</h4>
            <div class="cmp-offers">${rows}</div>
            ${note ? `<p class="cmp-note">${esc(note)}</p>` : ''}
            <p class="cmp-note">Ceny jsou orientační a pocházejí z vyhledávání Googlu. Před koupí si je ověř na stránce obchodu.</p>
            ${fallback}`;
    }

    function cardInfo(card) {
        const addBtn = $('[data-action="add-search-item"]', card);
        return {
            title: (($('.card-title', card) || {}).textContent || '').trim(),
            img: safeUrl((($('.card-img img', card)) || {}).src),
            sub: (($('.card-sub', card) || {}).textContent || '').trim(),
            anchor: parsePrice(($('.card-price', card) || {}).textContent),
            idkey: addBtn ? addBtn.dataset.idkey : '',
            orig: '',
        };
    }

    // dárek v seznamu: cena se nebere jako vodítko, protože ji mohl někdo zadat ručně
    function rowInfo(row) {
        const a = $('.row-title a', row);
        const im = $('img.row-img', row);
        const href = a ? safeUrl(a.href) : '';
        return {
            title: (($('.row-title', row) || {}).textContent || '').trim(),
            img: im ? safeUrl(im.src) : '',
            sub: (($('.row-note', row) || {}).textContent || '').trim(),
            anchor: null,
            idkey: '',
            orig: href && !isGoogle(href) ? href : '',
        };
    }

    let seq = 0;

    function prefetchBest(my, o) {
        if (!o || !CFG.SERPER_KEY || (o.url && !isGoogle(o.url))) return;
        resolveShopUrl(o).then((url) => {
            if (!url || my !== seq) return;
            o.url = url;
            document.querySelectorAll('[data-buy="0"]').forEach((a) => { a.href = url; });
        }).catch(() => { /* tlačítko si odkaz dohledá při kliknutí */ });
    }

    function openCompare(info) {
        const { title, img, sub, anchor, idkey, orig } = info;

        const fallback = `
            <div class="cmp-more">
                ${orig ? `<a class="btn btn-secondary btn-sm" href="${esc(orig)}" target="_blank" rel="noopener noreferrer">Původní odkaz</a>` : ''}
                <a class="btn btn-secondary btn-sm" href="https://www.zbozi.cz/?q=${enc(title)}" target="_blank" rel="noopener noreferrer">Zboží.cz</a>
                <a class="btn btn-secondary btn-sm" href="https://www.heureka.cz/?h%5Bfraze%5D=${enc(title)}" target="_blank" rel="noopener noreferrer">Heureka</a>
            </div>`;

        const my = ++seq;
        $('#modalBody').innerHTML = `
            <button type="button" class="icon-btn modal-close" data-action="modal-close" aria-label="Zavřít"><i class="fa-solid fa-xmark"></i></button>
            <div class="cmp">
                ${img ? `<div class="cmp-photo"><img src="${esc(img)}" alt=""></div>` : ''}
                <h2 class="cmp-title">${esc(title)}</h2>
                ${sub ? `<p class="cmp-sub">${esc(sub)}</p>` : ''}
                <div id="cmpBody" class="cmp-body"><p class="cmp-loading"><i class="fa-solid fa-snowflake fa-spin"></i> Porovnávám ceny v obchodech...</p></div>
                ${idkey ? `<button type="button" class="btn btn-secondary btn-block cmp-add" data-cmp-add="${esc(idkey)}">+ Přidat do mého seznamu</button>` : ''}
            </div>`;
        $('#modal').hidden = false;

        fetchOffers(title, anchor).then((res) => {
            const box = $('#cmpBody');
            if (my !== seq || !box) return;
            box.innerHTML = resultHTML(res, fallback);
            prefetchBest(my, res.offers[0]);
        }).catch((err) => {
            const box = $('#cmpBody');
            if (my !== seq || !box) return;
            box.innerHTML = `<p class="cmp-note">${esc(errorText(err))}</p>${fallback}`;
        });
    }

    /* Zachytí kliknutí dřív než script.js. */
    document.addEventListener('click', (e) => {
        const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };

        // tlačítka "Koupit" / "Do obchodu" v okně
        const buy = e.target.closest('[data-buy]');
        if (buy) { stop(); buyNow(shown[Number(buy.dataset.buy)]); return; }

        // přidání do seznamu z okna
        const add = e.target.closest('[data-cmp-add]');
        if (add) {
            stop();
            const real = document.querySelector(`[data-action="add-search-item"][data-idkey="${CSS.escape(add.dataset.cmpAdd)}"]`);
            if (real) real.click();
            return;
        }

        // odkaz "Koupit v ..." na kartě ve vyhledávání, který vede jen přes Google
        const store = e.target.closest('.card-stores a');
        if (store && isGoogle(store.href)) {
            const card = store.closest('.card');
            if (card) {
                stop();
                const info = cardInfo(card);
                buyNow({ title: info.title, shop: info.sub, url: store.href });
                return;
            }
        }

        // dárek v seznamu (vlastním i sdíleném)
        const rowEl = e.target.closest('.rows .row');
        if (rowEl && !e.target.closest('[data-action], button') && e.target.closest('.row-main, .row-img, .row-price')) {
            const info = rowInfo(rowEl);
            if (info.title) { stop(); openCompare(info); return; }
        }

        // karta zboží ve vyhledávání
        const open = e.target.closest('[data-action="open-product"]');
        if (!open) return;
        const card = open.closest('.card');
        if (!card) return;
        stop();
        openCompare(cardInfo(card));
    }, true);

    window.GiftCompare = { parsePrice, choose, resolveShopUrl };
})();