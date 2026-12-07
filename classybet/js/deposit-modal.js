/**
 * Unified Deposit Methods Module – Frontend
 * Renders a tabbed deposit UI into a host page's #deposit-methods mount:
 *
 *   Tab 1 – 💳 Instant Top-Up (Selar checkout links, USD-anchored tiers)
 *   Tab 2 – 🪙 Crypto (amount form → window.openCryptoDepositModal)
 *
 * Backend contract:
 *   GET  /api/payments/topup-options → { success, currency, tiers:[{id,label,usdAmount,amount,currency,payCurrency,payAmount,isUsdFallback}] }
 *   POST /api/payments/topup         → { success, reference, amount, currency, payCurrency, payAmount, checkoutUrl }
 *   POST /api/support/chat           → support notification (same shape as crypto-deposit.js)
 *   GET  /api/payments/limits        → { currency, deposit:{min,max,formattedMin,formattedMax} }
 *
 * Usage:
 *   <div id="deposit-methods"></div> + this script → auto-renders on DOMContentLoaded
 *   window.renderDepositMethods()          – manual render into #deposit-methods
 *   window.openTopupForFee({fee, withdrawalId, onSuccess}) – activation-fee overlay
 *   window.__dmSetContext({withdrawalId})  – internal context for the next topup POST
 *
 * Mirrors crypto-deposit.js architecture: IIFE, injected scoped CSS (dm- prefix),
 * apiRoot() → API_BASE → localhost:4000 / back.classybetaviator.com,
 * token via localStorage 'user_token', user via localStorage 'userData'.
 */

'use strict';

(function () {

    // Resolved lazily: pages expose the backend as API_BASE (const), API, or not at all.
    function apiRoot() {
        try { if (typeof API_BASE !== 'undefined' && API_BASE) return API_BASE; } catch (e) { }
        try { if (typeof API !== 'undefined' && API) return API; } catch (e) { }
        if (typeof window.API_BASE !== 'undefined' && window.API_BASE) return window.API_BASE;
        var h = window.location.hostname, p = window.location.protocol;
        return (h === 'localhost' || h === '127.0.0.1' || p === 'file:')
            ? 'http://localhost:4000'
            : 'https://back.classybetaviator.com';
    }

    // ─── Helpers ───────────────────────────────────────────────────────────────

    function _getToken() { return localStorage.getItem('user_token'); }

    function _getUserData() {
        try { return JSON.parse(localStorage.getItem('userData') || '{}') || {}; }
        catch (e) { return {}; }
    }

    function _getCurrency() {
        var u = _getUserData();
        return u.currency || 'USD';
    }

    function _fmt(amount, currency) {
        if (typeof window.formatCurrency === 'function') {
            return window.formatCurrency(amount, currency);
        }
        var sym = (typeof window.getCurrencySymbol === 'function') ? window.getCurrencySymbol(currency) : currency;
        return sym + ' ' + Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function _fmtUsd(amount) {
        var n = Number(amount);
        if (isNaN(n)) return '$—';
        return '$' + n.toLocaleString('en-US', { minimumFractionDigits: (n % 1 === 0 ? 0 : 2), maximumFractionDigits: 2 });
    }

    function _esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function _showErr(el, msg) {
        if (!el) return;
        el.textContent = msg;
        el.style.display = 'block';
        clearTimeout(el._t);
        el._t = setTimeout(function () { el.style.display = 'none'; }, 8000);
    }

    // ─── State ─────────────────────────────────────────────────────────────────

    var _ctx = { withdrawalId: null };       // set via window.__dmSetContext
    var _topupOpts = null;                   // cached /topup-options response {currency, tiers}
    var _topupOptsPromise = null;
    var _limits = null;                      // cached /payments/limits response
    var _limitsPromise = null;
    var _ui = null;                          // refs into the #deposit-methods mount
    var _selectedTierId = null;

    // ─── Styles ────────────────────────────────────────────────────────────────

    function _injectStyles() {
        if (document.getElementById('dm-styles')) return;
        var style = document.createElement('style');
        style.id = 'dm-styles';
        style.textContent = [
            '@keyframes dmFade{from{opacity:0}to{opacity:1}}',
            '.dm-tabs{display:flex;gap:.5rem;margin-bottom:1.25rem;}',
            '.dm-tab{flex:1;padding:.7rem .5rem;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.12);border-radius:10px;color:#ccc;font-weight:700;font-size:.9rem;cursor:pointer;transition:all .2s;font-family:inherit;}',
            '.dm-tab:hover{border-color:rgba(48,252,190,.4);color:#fff;}',
            '.dm-tab.dm-active{border-color:#30fcbe;color:#30fcbe;background:rgba(48,252,190,.08);box-shadow:0 0 0 2px rgba(48,252,190,.1);}',
            '.dm-tiergrid{display:grid;grid-template-columns:repeat(3,1fr);gap:.75rem;margin-bottom:1.25rem;}',
            '.dm-tier{border-radius:12px;padding:.9rem .5rem;text-align:center;cursor:pointer;border:2px solid rgba(255,255,255,.1);background:rgba(255,255,255,.03);transition:all .25s;position:relative;color:#fff;font-family:inherit;}',
            '.dm-tier:hover{transform:translateY(-2px);border-color:rgba(48,252,190,.4);box-shadow:0 6px 18px rgba(0,0,0,.35);}',
            '.dm-tier.dm-sel{border-color:#30fcbe;background:rgba(48,252,190,.08);box-shadow:0 0 0 3px rgba(48,252,190,.12);}',
            '.dm-tier-amt{display:block;font-weight:800;font-size:1.05rem;color:#fff;}',
            '.dm-tier.dm-sel .dm-tier-amt{color:#30fcbe;}',
            '.dm-tier-sub{display:block;color:#999;font-size:.72rem;margin-top:.3rem;}',
            '.dm-err{display:none;background:rgba(251,2,76,.12);border:1px solid rgba(251,2,76,.3);border-radius:8px;padding:.75rem 1rem;margin-bottom:1rem;color:#fb024c;font-size:.88rem;}',
            '.dm-label{display:block;color:#30fcbe;font-weight:600;font-size:.9rem;margin-bottom:.6rem;}',
            '.dm-amount-wrap{position:relative;margin-bottom:.5rem;}',
            '.dm-amount{width:100%;padding:.95rem 5.5rem .95rem 1rem;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.15);border-radius:10px;color:#fff;font-size:1.15rem;font-weight:600;box-sizing:border-box;}',
            '.dm-amount:focus{outline:none;border-color:#30fcbe;box-shadow:0 0 0 3px rgba(48,252,190,.12);}',
            '.dm-cur{position:absolute;right:1rem;top:50%;transform:translateY(-50%);color:#999;font-weight:600;font-size:.95rem;}',
            '.dm-hint{color:#888;font-size:.8rem;margin-bottom:1rem;display:block;min-height:1em;}',
            '.dm-btn-main{width:100%;padding:.85rem;background:linear-gradient(135deg,#30fcbe,#28d1a0);color:#04121c;border:none;border-radius:9px;cursor:pointer;font-weight:800;font-size:.95rem;transition:all .2s;}',
            '.dm-btn-main:hover{filter:brightness(1.08);transform:translateY(-1px);}',
            '.dm-btn-main:disabled{opacity:.55;cursor:not-allowed;transform:none;}',
            '.dm-btn-ghost{width:100%;padding:.85rem;border:1px solid #666;background:transparent;color:#ccc;border-radius:9px;cursor:pointer;font-weight:600;transition:all .2s;}',
            '.dm-btn-ghost:hover{border-color:#999;color:#fff;}',
            '.dm-actions{display:flex;gap:.75rem;margin-top:1.25rem;}',
            '.dm-actions.dm-col{flex-direction:column;}',
            '.dm-actions .dm-btn-main,.dm-actions .dm-btn-ghost{flex:1;width:auto;}',
            '.dm-await{text-align:center;padding:.5rem 0;animation:dmFade .25s ease;}',
            '.dm-check{width:60px;height:60px;border-radius:50%;background:rgba(48,252,190,.12);border:2px solid #30fcbe;display:flex;align-items:center;justify-content:center;margin:0 auto;font-size:1.8rem;color:#30fcbe;}',
            '.dm-await h4{color:#30fcbe;margin:.75rem 0 .5rem;font-size:1.15rem;}',
            '.dm-await p{color:#ccc;font-size:.9rem;line-height:1.6;margin:.3rem 0;}',
            '.dm-await .dm-note{color:#999;font-size:.8rem;}',
            '.dm-ref{font-family:"Courier New",monospace;color:#ffc107;font-weight:700;}',
            '.dm-back{display:inline-block;margin-top:1rem;color:#888;font-size:.82rem;cursor:pointer;text-decoration:underline;background:none;border:none;padding:0;font-family:inherit;}',
            '.dm-back:hover{color:#ccc;}',
            '.dm-loading{color:#888;font-size:.85rem;text-align:center;padding:1.5rem 0;grid-column:1/-1;}',
            '#dm-fee-overlay{position:fixed;inset:0;background:rgba(4,8,18,.88);z-index:12500;display:flex;align-items:center;justify-content:center;animation:dmFade .25s ease;}',
            '#dm-fee-box{background:linear-gradient(135deg,rgba(20,25,40,.98),rgba(15,20,35,.98));border:1px solid rgba(48,252,190,.25);border-radius:18px;max-width:480px;width:92%;max-height:92vh;overflow-y:auto;box-shadow:0 16px 60px rgba(0,0,0,.65);font-family:Inter,sans-serif;color:#fff;}',
            '.dm-fee-head{display:flex;justify-content:space-between;align-items:center;padding:1.4rem 1.75rem;border-bottom:1px solid rgba(48,252,190,.15);}',
            '.dm-fee-head h3{margin:0;color:#30fcbe;font-size:1.15rem;display:flex;align-items:center;gap:.6rem;}',
            '.dm-fee-close{background:none;border:none;color:#999;font-size:1.6rem;cursor:pointer;line-height:1;padding:0;}',
            '.dm-fee-close:hover{color:#fff;}',
            '.dm-fee-body{padding:1.75rem;}',
            '.dm-fee-msg{color:#ccc;font-size:.95rem;line-height:1.6;margin:0 0 1.25rem;}',
            '@media(max-width:560px){.dm-tiergrid{grid-template-columns:repeat(2,1fr);}}',
            '@media(max-width:400px){.dm-tiergrid{grid-template-columns:1fr;}}'
        ].join('\n');
        document.head.appendChild(style);
    }

    // ─── Data ──────────────────────────────────────────────────────────────────

    async function _loadTopupOptions() {
        if (_topupOpts) return _topupOpts;
        if (_topupOptsPromise) return _topupOptsPromise;

        _topupOptsPromise = (async function () {
            var token = _getToken();
            try {
                var res = await fetch(apiRoot() + '/api/payments/topup-options', {
                    headers: token ? { 'Authorization': 'Bearer ' + token } : {}
                });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                var data = await res.json();
                var tiers = (data && Array.isArray(data.tiers)) ? data.tiers : [];
                _topupOpts = { currency: data.currency || _getCurrency(), tiers: tiers };
            } catch (e) {
                console.warn('topup-options fetch failed:', e.message);
                _topupOpts = { currency: _getCurrency(), tiers: [] };
            }
            _topupOptsPromise = null;
            return _topupOpts;
        })();

        return _topupOptsPromise;
    }

    async function _loadLimits() {
        if (_limits) return _limits;
        if (_limitsPromise) return _limitsPromise;

        _limitsPromise = (async function () {
            var token = _getToken();
            try {
                var res = await fetch(apiRoot() + '/api/payments/limits', {
                    headers: token ? { 'Authorization': 'Bearer ' + token } : {}
                });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                var data = await res.json();
                _limits = {
                    currency: data.currency || _getCurrency(),
                    min: (data.deposit && typeof data.deposit.min === 'number') ? data.deposit.min : null,
                    max: (data.deposit && typeof data.deposit.max === 'number') ? data.deposit.max : null,
                    formattedMin: data.deposit && data.deposit.formattedMin,
                    formattedMax: data.deposit && data.deposit.formattedMax
                };
            } catch (e) {
                console.warn('payment limits fetch failed:', e.message);
                _limits = { currency: _getCurrency(), min: null, max: null, formattedMin: null, formattedMax: null };
            }
            if (typeof _limits.min !== 'number') {
                _limits.min = (typeof window.dynamicMinDeposit === 'number') ? window.dynamicMinDeposit : 5;
            }
            if (typeof _limits.max !== 'number') {
                _limits.max = (typeof window.dynamicMaxDeposit === 'number') ? window.dynamicMaxDeposit : 10000;
            }
            _limitsPromise = null;
            return _limits;
        })();

        return _limitsPromise;
    }

    function _cryptoCurrency() {
        return (_topupOpts && _topupOpts.currency) || (_limits && _limits.currency) || _getCurrency();
    }

    // ─── Top-up: declare + awaiting state (shared by tab UI and fee overlay) ───

    async function _submitTopup(o) {
        // o: {tierId, tier, btn, errEl, mainEl, awaitEl, withdrawalId, onDeclared}
        var errEl = o.errEl;
        if (errEl) errEl.style.display = 'none';

        var token = _getToken();
        if (!token) { _showErr(errEl, 'Please login to make a deposit'); return; }

        // Popup-blocker safe: open the tab synchronously inside the click handler.
        var checkoutTab = null;
        try { checkoutTab = window.open('', '_blank'); } catch (e) { checkoutTab = null; }

        var btn = o.btn;
        var orig = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Processing…';
        }

        try {
            var body = { tierId: o.tierId };
            var wId = o.withdrawalId || null;
            if (wId) body.withdrawalId = wId;

            var res = await fetch(apiRoot() + '/api/payments/topup', {
                method: 'POST',
                headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            var data = await res.json();
            if (!res.ok || !data.success) throw new Error(data.error || 'Failed to start top-up');

            if (checkoutTab && !checkoutTab.closed) {
                try { checkoutTab.location.href = data.checkoutUrl; }
                catch (e) { try { checkoutTab.close(); } catch (e2) { } checkoutTab = null; }
            } else {
                checkoutTab = null;
            }

            _renderAwaiting(o.awaitEl, o.mainEl, data, o.tier);
            if (typeof o.onDeclared === 'function') {
                try { o.onDeclared(data); } catch (e) { }
            }
        } catch (e) {
            if (checkoutTab) { try { checkoutTab.close(); } catch (e2) { } }
            _showErr(errEl, e.message || 'Something went wrong. Please try again.');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = orig;
            }
        }
    }

    function _renderAwaiting(container, mainEl, data, tier) {
        container.innerHTML = [
            '<div class="dm-await">',
            '  <div class="dm-check"><i class="fas fa-check"></i></div>',
            '  <h4>Deposit Declared!</h4>',
            '  <p>Reference: <span class="dm-ref"></span></p>',
            '  <p class="dm-await-amts"></p>',
            '  <p>Complete payment in the Selar tab that just opened.<br>If it didn\'t open, use the button below.</p>',
            '  <p class="dm-note">Credited within ~15 min after verification.</p>',
            '  <div class="dm-actions">',
            '    <button type="button" class="dm-btn-ghost dm-reopen"><i class="fas fa-external-link-alt"></i> REOPEN CHECKOUT</button>',
            '    <button type="button" class="dm-btn-main dm-paid"><i class="fas fa-bell"></i> I\'VE PAID — NOTIFY SUPPORT</button>',
            '  </div>',
            '  <button type="button" class="dm-back">← Back</button>',
            '</div>'
        ].join('\n');

        container.querySelector('.dm-ref').textContent = data.reference || '';
        var payTxt = _fmt(data.payAmount, data.payCurrency);
        var creditTxt = _fmt(data.amount, data.currency);
        container.querySelector('.dm-await-amts').textContent =
            'Pay ' + payTxt + ' → credited ' + creditTxt;

        if (mainEl) mainEl.style.display = 'none';
        container.style.display = 'block';

        container.querySelector('.dm-reopen').addEventListener('click', function () {
            window.open(data.checkoutUrl, '_blank');
        });

        var paidBtn = container.querySelector('.dm-paid');
        paidBtn.addEventListener('click', function () {
            paidBtn.disabled = true;
            paidBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Notifying…';
            _notifySupportTopup(data, tier, function () {
                paidBtn.innerHTML = '<i class="fas fa-check"></i> Notified ✓';
            });
        });

        container.querySelector('.dm-back').addEventListener('click', function () {
            container.style.display = 'none';
            container.innerHTML = '';
            if (mainEl) mainEl.style.display = 'block';
        });
    }

    function _notifySupportTopup(data, tier, done) {
        var finished = false;
        function finish() {
            if (finished) return;
            finished = true;
            if (typeof done === 'function') done();
        }
        try {
            var userData = _getUserData();
            var tierTxt = (tier && tier.label) ? tier.label
                : (data.payAmount != null ? (data.payAmount + ' ' + (data.payCurrency || '')) : 'top-up');
            fetch(apiRoot() + '/api/support/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (_getToken() || '') },
                body: JSON.stringify({
                    message: '🔔 SELAR TOP-UP DECLARED\nUser: ' + (userData.username || 'unknown') +
                        '\nAmount: ' + data.amount + ' ' + (data.currency || '') +
                        '\nTier: ' + tierTxt +
                        '\nPay: ' + data.payAmount + ' ' + (data.payCurrency || '') +
                        '\nReference: ' + data.reference +
                        '\nTime: ' + new Date().toLocaleString(),
                    page: window.location.pathname, url: window.location.href
                })
            }).then(finish).catch(finish);
            setTimeout(finish, 5000);
        } catch (e) { finish(); }
    }

    // ─── Tab UI (inside #deposit-methods) ─────────────────────────────────────

    function _showTab(which) {
        if (!_ui) return;
        if (which === 'topup' && !_ui.topupAvailable) which = 'crypto';
        _ui.tabTopup.classList.toggle('dm-active', which === 'topup');
        _ui.tabCrypto.classList.toggle('dm-active', which === 'crypto');
        _ui.paneTopup.style.display = (which === 'topup') ? 'block' : 'none';
        _ui.paneCrypto.style.display = (which === 'crypto') ? 'block' : 'none';
    }

    function _renderTiers() {
        var grid = _ui.tiergrid;
        grid.innerHTML = '';
        _selectedTierId = null;
        _ui.topupBtn.disabled = true;

        _topupOpts.tiers.forEach(function (t) {
            var card = document.createElement('button');
            card.type = 'button';
            card.className = 'dm-tier';

            var amtEl = document.createElement('span');
            amtEl.className = 'dm-tier-amt';
            var subEl = document.createElement('span');
            subEl.className = 'dm-tier-sub';

            if (t.isUsdFallback) {
                // USD-anchored fallback: "$10" bold + "≈ KES 1,450" subline
                amtEl.textContent = _fmtUsd(t.payAmount != null ? t.payAmount : t.usdAmount);
                subEl.textContent = '≈ ' + _fmt(t.amount, t.currency || _topupOpts.currency);
            } else {
                amtEl.textContent = _fmt(t.amount, t.currency || _topupOpts.currency);
                subEl.textContent = t.label ? String(t.label) : '';
            }

            card.appendChild(amtEl);
            card.appendChild(subEl);
            card.addEventListener('click', function () {
                _selectedTierId = t.id;
                grid.querySelectorAll('.dm-tier').forEach(function (el) { el.classList.remove('dm-sel'); });
                card.classList.add('dm-sel');
                _ui.topupBtn.disabled = false;
            });
            grid.appendChild(card);
        });
    }

    async function _initData() {
        var opts = await _loadTopupOptions();
        _ui.topupAvailable = !!(opts.tiers && opts.tiers.length);
        _ui.cur.textContent = opts.currency || _getCurrency();

        if (_ui.topupAvailable) {
            _renderTiers();
            _showTab('topup');
        } else {
            _ui.tiergrid.innerHTML = '<div class="dm-loading">Instant top-up unavailable right now.</div>';
            _ui.tabTopup.style.display = 'none';
            _showTab('crypto');
        }

        var lim = await _loadLimits();
        var cur = _cryptoCurrency();
        _ui.limitsHint.textContent = 'Min: ' + (lim.formattedMin || _fmt(lim.min, cur)) +
            ' • Max: ' + (lim.formattedMax || _fmt(lim.max, cur));
    }

    async function _cryptoContinue() {
        var errEl = _ui.cryptoErr;
        errEl.style.display = 'none';

        var amount = parseFloat(_ui.amountInput.value);
        var lim = await _loadLimits();
        var cur = _cryptoCurrency();

        if (isNaN(amount) || amount <= 0) {
            return _showErr(errEl, 'Please enter a valid amount');
        }
        if (amount < lim.min || amount > lim.max) {
            return _showErr(errEl, 'Amount must be between ' +
                (lim.formattedMin || _fmt(lim.min, cur)) + ' and ' +
                (lim.formattedMax || _fmt(lim.max, cur)));
        }

        if (typeof window.openCryptoDepositModal !== 'function') {
            return _showErr(errEl, 'Deposit system not loaded. Please refresh the page.');
        }

        // Hide host page's #deposit-modal wrapper if present (dashboard/base)
        var hostModal = document.getElementById('deposit-modal');
        if (hostModal) hostModal.style.display = 'none';

        window.openCryptoDepositModal({ presetAmount: amount });
    }

    function renderDepositMethods() {
        var mount = document.getElementById('deposit-methods');
        if (!mount) return;
        _injectStyles();

        mount.innerHTML = [
            '<div class="dm-tabs">',
            '  <button type="button" class="dm-tab dm-active" id="dm-tab-topup">💳 Instant Top-Up</button>',
            '  <button type="button" class="dm-tab" id="dm-tab-crypto">🪙 Crypto</button>',
            '</div>',
            '<div id="dm-pane-topup">',
            '  <div class="dm-err" id="dm-topup-err"></div>',
            '  <div id="dm-topup-main">',
            '    <div class="dm-tiergrid" id="dm-tiergrid"><div class="dm-loading">Loading top-up options…</div></div>',
            '    <button type="button" class="dm-btn-main" id="dm-topup-btn" disabled><i class="fas fa-bolt"></i> DEPOSIT</button>',
            '  </div>',
            '  <div id="dm-topup-await" style="display:none;"></div>',
            '</div>',
            '<div id="dm-pane-crypto" style="display:none;">',
            '  <label class="dm-label" for="dm-amount">Deposit Amount</label>',
            '  <div class="dm-amount-wrap">',
            '    <input type="number" id="dm-amount" class="dm-amount" min="0" step="any" placeholder="0.00">',
            '    <span class="dm-cur" id="dm-cur">…</span>',
            '  </div>',
            '  <span class="dm-hint" id="dm-limits-hint">Loading limits…</span>',
            '  <div class="dm-err" id="dm-crypto-err"></div>',
            '  <button type="button" class="dm-btn-main" id="dm-crypto-btn"><i class="fas fa-coins"></i> CONTINUE</button>',
            '</div>'
        ].join('\n');

        _ui = {
            mount: mount,
            topupAvailable: false,
            tabTopup: document.getElementById('dm-tab-topup'),
            tabCrypto: document.getElementById('dm-tab-crypto'),
            paneTopup: document.getElementById('dm-pane-topup'),
            paneCrypto: document.getElementById('dm-pane-crypto'),
            tiergrid: document.getElementById('dm-tiergrid'),
            topupErr: document.getElementById('dm-topup-err'),
            topupMain: document.getElementById('dm-topup-main'),
            topupAwait: document.getElementById('dm-topup-await'),
            topupBtn: document.getElementById('dm-topup-btn'),
            amountInput: document.getElementById('dm-amount'),
            cur: document.getElementById('dm-cur'),
            limitsHint: document.getElementById('dm-limits-hint'),
            cryptoErr: document.getElementById('dm-crypto-err'),
            cryptoBtn: document.getElementById('dm-crypto-btn')
        };

        _ui.tabTopup.addEventListener('click', function () { _showTab('topup'); });
        _ui.tabCrypto.addEventListener('click', function () { _showTab('crypto'); });
        _ui.cryptoBtn.addEventListener('click', _cryptoContinue);
        _ui.amountInput.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); _cryptoContinue(); }
        });
        _ui.topupBtn.addEventListener('click', function () {
            if (!_selectedTierId || !_topupOpts) return;
            var tier = null;
            _topupOpts.tiers.forEach(function (t) { if (t.id === _selectedTierId) tier = t; });
            _submitTopup({
                tierId: _selectedTierId,
                tier: tier,
                btn: _ui.topupBtn,
                errEl: _ui.topupErr,
                mainEl: _ui.topupMain,
                awaitEl: _ui.topupAwait
            });
        });

        _initData();
    }

    // ─── Fee overlay (openTopupForFee) ─────────────────────────────────────────

    function _closeFeeOverlay(overlay) {
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
        document.body.style.overflow = '';
    }

    function _feeCryptoFallback(fee, withdrawalId, onSuccess) {
        if (typeof window.openCryptoDepositModal === 'function') {
            window.openCryptoDepositModal({
                presetAmount: Math.round(fee * 100) / 100,
                lockAmount: true,
                withdrawalId: withdrawalId,
                onSuccess: onSuccess
            });
        }
    }

    function _showFeeOverlay(o) {
        // o: {fee, tier, currency, withdrawalId, onSuccess}
        _injectStyles();
        var existing = document.getElementById('dm-fee-overlay');
        if (existing) existing.parentNode.removeChild(existing);

        var overlay = document.createElement('div');
        overlay.id = 'dm-fee-overlay';
        overlay.innerHTML = [
            '<div id="dm-fee-box" role="dialog" aria-modal="true">',
            '  <div class="dm-fee-head"><h3><i class="fas fa-bolt"></i> Instant Top-Up</h3><button class="dm-fee-close" aria-label="Close">×</button></div>',
            '  <div class="dm-fee-body">',
            '    <div class="dm-err" id="dm-fee-err"></div>',
            '    <div id="dm-fee-main">',
            '      <p class="dm-fee-msg"></p>',
            '      <div class="dm-actions dm-col">',
            '        <button type="button" class="dm-btn-main" id="dm-fee-selar"></button>',
            '        <button type="button" class="dm-btn-ghost" id="dm-fee-crypto"><i class="fas fa-coins"></i> PAY WITH CRYPTO</button>',
            '      </div>',
            '    </div>',
            '    <div id="dm-fee-await" style="display:none;"></div>',
            '  </div>',
            '</div>'
        ].join('\n');
        document.body.appendChild(overlay);
        document.body.style.overflow = 'hidden';

        var tier = o.tier;
        var creditTxt = _fmt(tier.amount, tier.currency || o.currency);

        overlay.querySelector('.dm-fee-msg').innerHTML =
            'Activation fee of <strong style="color:#ffc107;">' + _esc(_fmt(o.fee, o.currency)) +
            '</strong> will be covered by the <strong style="color:#30fcbe;">' +
            _esc(tier.label || creditTxt) + '</strong> (' + _esc(creditTxt) + ') top-up.';

        var selarBtn = overlay.querySelector('#dm-fee-selar');
        selarBtn.innerHTML = '<i class="fas fa-bolt"></i> PAY ' + _esc(creditTxt) + ' VIA SELAR';

        overlay.querySelector('.dm-fee-close').addEventListener('click', function () { _closeFeeOverlay(overlay); });
        overlay.addEventListener('click', function (e) { if (e.target === overlay) _closeFeeOverlay(overlay); });

        selarBtn.addEventListener('click', function () {
            _submitTopup({
                tierId: tier.id,
                tier: tier,
                btn: selarBtn,
                errEl: overlay.querySelector('#dm-fee-err'),
                mainEl: overlay.querySelector('#dm-fee-main'),
                awaitEl: overlay.querySelector('#dm-fee-await'),
                withdrawalId: o.withdrawalId,
                onDeclared: function () {
                    if (typeof o.onSuccess === 'function') { try { o.onSuccess(); } catch (e) { } }
                }
            });
        });

        overlay.querySelector('#dm-fee-crypto').addEventListener('click', function () {
            _closeFeeOverlay(overlay);
            _feeCryptoFallback(o.fee, o.withdrawalId, o.onSuccess);
        });
    }

    async function openTopupForFee(opts) {
        opts = opts || {};
        var fee = (typeof opts.fee === 'number') ? opts.fee : parseFloat(opts.fee);
        var withdrawalId = opts.withdrawalId || null;
        var onSuccess = opts.onSuccess || null;

        __dmSetContext({ withdrawalId: withdrawalId });

        if (isNaN(fee) || fee <= 0) {
            return _feeCryptoFallback(0, withdrawalId, onSuccess);
        }

        var optsData = await _loadTopupOptions();
        var tiers = (optsData && optsData.tiers) || [];

        // Smallest tier whose credited amount (in the user's currency) covers the fee
        var eligible = tiers.filter(function (t) {
            return t && typeof t.amount === 'number' && t.amount >= fee;
        }).sort(function (a, b) { return a.amount - b.amount; });
        var tier = eligible[0];

        if (!tier) {
            // No tier covers the fee (or options failed) — straight to crypto
            return _feeCryptoFallback(fee, withdrawalId, onSuccess);
        }

        _showFeeOverlay({
            fee: fee,
            tier: tier,
            currency: optsData.currency || _getCurrency(),
            withdrawalId: withdrawalId,
            onSuccess: onSuccess
        });
    }

    // ─── Public API ────────────────────────────────────────────────────────────

    function __dmSetContext(ctx) {
        ctx = ctx || {};
        _ctx.withdrawalId = ctx.withdrawalId || null;
    }

    window.renderDepositMethods = renderDepositMethods;
    window.openTopupForFee = openTopupForFee;
    window.__dmSetContext = __dmSetContext;

    // Auto-render on DOMContentLoaded if the mount exists
    function _auto() {
        if (document.getElementById('deposit-methods')) renderDepositMethods();
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', _auto);
    } else {
        _auto();
    }

})();
