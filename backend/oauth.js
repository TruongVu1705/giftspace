const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

/**
 * Load key=value pairs from .env files into process.env (without overwriting existing vars).
 */
function loadEnvFiles() {
    const candidates = [
        path.join(__dirname, '.env'),
        path.join(__dirname, '../.env')
    ];
    for (const envPath of candidates) {
        if (!fs.existsSync(envPath)) continue;
        try {
            const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith('#')) continue;
                const eqIdx = trimmed.indexOf('=');
                if (eqIdx === -1) continue;
                const key = trimmed.slice(0, eqIdx).trim();
                let val = trimmed.slice(eqIdx + 1).trim();
                if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                    val = val.slice(1, -1);
                }
                if (key && !(key in process.env)) {
                    process.env[key] = val;
                }
            }
        } catch (err) {
            console.warn('[OAuth] Could not parse .env file:', envPath, err.message);
        }
    }
}

loadEnvFiles();

const STATE_TTL_MS = 10 * 60 * 1000;
const EXCHANGE_TTL_MS = 2 * 60 * 1000;
const oauthStateStore = new Map();
const oauthExchangeStore = new Map();

function pruneExpiredStores() {
    const now = Date.now();
    for (const [k, v] of oauthStateStore.entries()) {
        if (now - v.createdAt > STATE_TTL_MS) oauthStateStore.delete(k);
    }
    for (const [k, v] of oauthExchangeStore.entries()) {
        if (now - v.createdAt > EXCHANGE_TTL_MS) oauthExchangeStore.delete(k);
    }
}

function getRequestOrigin(req) {
    const protoHeader = req.headers['x-forwarded-proto'];
    const proto = protoHeader ? String(protoHeader).split(',')[0].trim() : (req.protocol || 'http');
    const host = req.get('host') || 'localhost:3000';
    return `${proto}://${host}`;
}

function resolveSafeOrigin(rawOrigin, req) {
    const fallback = getRequestOrigin(req);
    if (!rawOrigin) return fallback;
    try {
        const parsed = new URL(rawOrigin);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
        const host = parsed.hostname.toLowerCase();
        const extraAllowed = (process.env.ALLOWED_ORIGINS || '')
            .split(',')
            .map(s => s.trim().toLowerCase())
            .filter(Boolean);
        const frontendUrl = process.env.FRONTEND_URL ? new URL(process.env.FRONTEND_URL).origin.toLowerCase() : '';

        const isAllowed =
            host === 'localhost' ||
            host === '127.0.0.1' ||
            host.endsWith('.netlify.app') ||
            host.endsWith('.onrender.com') ||
            parsed.origin.toLowerCase() === fallback.toLowerCase() ||
            (frontendUrl && parsed.origin.toLowerCase() === frontendUrl) ||
            extraAllowed.includes(parsed.origin.toLowerCase());

        return isAllowed ? parsed.origin : fallback;
    } catch {
        return fallback;
    }
}

function getCallbackUri(provider, req) {
    const key = provider.toLowerCase() === 'google' ? 'GOOGLE_REDIRECT_URI' : 'FACEBOOK_REDIRECT_URI';
    if (process.env[key] && process.env[key].trim()) {
        return process.env[key].trim();
    }
    const base = (process.env.PUBLIC_URL && process.env.PUBLIC_URL.trim().replace(/\/+$/, '')) || getRequestOrigin(req);
    return `${base}/api/auth/${provider.toLowerCase()}/callback`;
}

function getOAuthCredentials(provider) {
    if (provider === 'google') {
        return {
            clientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
            clientSecret: (process.env.GOOGLE_CLIENT_SECRET || '').trim()
        };
    }
    return {
        clientId: (process.env.FACEBOOK_APP_ID || '').trim(),
        clientSecret: (process.env.FACEBOOK_APP_SECRET || '').trim()
    };
}

function formatUserPublic(row) {
    if (!row) return null;
    return {
        id: row.id,
        email: row.email,
        full_name: row.full_name || '',
        avatar_url: row.avatar_url || '',
        google_id: row.google_id || null,
        facebook_id: row.facebook_id || null,
        auth_provider: row.auth_provider || 'local',
        has_password: Boolean(row.password_hash && row.password_hash.length > 0),
        is_pro_member: row.is_pro_member ? 1 : 0,
        is_admin: row.is_admin ? 1 : 0
    };
}

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function renderMissingConfigPage(providerLabel, callbackUri, reqOrigin) {
    const isGoogle = providerLabel === 'Google';
    const envKeys = isGoogle
        ? ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']
        : ['FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET'];
    const consoleUrl = isGoogle
        ? 'https://console.cloud.google.com/apis/credentials'
        : 'https://developers.facebook.com/apps/';
    const consoleName = isGoogle ? 'Google Cloud Console' : 'Meta for Developers';
    const accent = isGoogle ? '#1a73e8' : '#1877F2';

    return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Cấu hình đăng nhập ${providerLabel} - GiftSpace</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700&display=swap" rel="stylesheet">
  <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200" rel="stylesheet">
  <style>body { font-family: 'Plus Jakarta Sans', sans-serif; }</style>
</head>
<body class="bg-slate-50 text-slate-900 min-h-screen flex items-center justify-center p-4">
  <div class="w-full max-w-lg bg-white border border-slate-200 rounded-3xl p-6 sm:p-8 shadow-xl space-y-5">
    <div class="flex items-center gap-3">
      <div class="w-11 h-11 rounded-2xl flex items-center justify-center text-white font-bold shadow-sm" style="background:${accent}">
        <span class="material-symbols-outlined">key</span>
      </div>
      <div>
        <h1 class="text-lg font-bold">Chưa cấu hình ${providerLabel} OAuth 2.0</h1>
        <p class="text-xs text-slate-500">Cần Client ID & Secret để liên kết với tài khoản ${providerLabel} thật</p>
      </div>
    </div>

    <div class="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-2 leading-relaxed">
      <p class="font-semibold">Để người dùng đăng nhập trực tiếp bằng tài khoản ${providerLabel} thật:</p>
      <ol class="list-decimal pl-4 space-y-1">
        <li>Tạo OAuth App tại <a href="${consoleUrl}" target="_blank" class="underline font-semibold text-blue-700">${consoleName}</a>.</li>
        <li>Thêm <strong>Redirect URI</strong> bên dưới vào phần cài đặt OAuth của ${providerLabel}:</li>
      </ol>
      <div class="flex items-center gap-2 bg-white border border-amber-300 rounded-xl px-3 py-2 font-mono text-[11px] break-all">
        <span id="cb-uri" class="flex-1 select-all">${escapeHtml(callbackUri)}</span>
        <button onclick="navigator.clipboard.writeText(document.getElementById('cb-uri').textContent); this.textContent='Đã chép';" class="px-2 py-1 bg-slate-900 text-white rounded-lg text-[10px] font-sans font-semibold shrink-0 cursor-pointer">Copy</button>
      </div>
      <p>3. Khai báo 2 biến môi trường sau trong <code class="bg-white px-1.5 py-0.5 rounded border">backend/.env</code> (hoặc trên Render Dashboard):</p>
      <pre class="bg-slate-900 text-emerald-300 p-3 rounded-xl text-[11px] overflow-x-auto">${envKeys[0]}=...
${envKeys[1]}=...</pre>
    </div>

    <div class="flex items-center justify-end gap-2">
      <button type="button" onclick="if (window.opener) window.close(); else window.location.href='${escapeHtml(reqOrigin)}/index.html';"
        class="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer">
        Đóng cửa sổ
      </button>
    </div>
  </div>
</body>
</html>`;
}

function dbGet(db, sql, params = []) {
    return new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
    });
}

function dbRun(db, sql, params = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) return reject(err);
            resolve({ changes: this.changes, lastID: this.lastID });
        });
    });
}

async function upsertOrLinkOAuthUser(db, { provider, providerId, email, emailVerified, fullName, avatarUrl, mode, linkUserId }) {
    const isGoogle = provider === 'Google';
    const providerCol = isGoogle ? 'google_id' : 'facebook_id';
    const providerSlug = isGoogle ? 'google' : 'facebook';
    const cleanEmail = email && email.trim() ? email.trim().toLowerCase() : null;
    const displayName = (fullName && fullName.trim()) || (cleanEmail ? cleanEmail.split('@')[0] : `${provider} User`);
    const safeAvatar = avatarUrl || '';

    // 1. Account Linking Flow (authenticated user linking Google/Facebook from Profile)
    if (mode === 'link' && linkUserId) {
        const existingOwner = await dbGet(
            db,
            `SELECT id FROM users WHERE ${providerCol} = ? AND id != ?`,
            [providerId, linkUserId]
        );
        if (existingOwner) {
            throw new Error(`Tài khoản ${provider} này đã được liên kết với một tài khoản GiftSpace khác!`);
        }

        const currentUser = await dbGet(db, `SELECT * FROM users WHERE id = ?`, [linkUserId]);
        if (!currentUser) {
            throw new Error('Không tìm thấy tài khoản GiftSpace hiện tại để liên kết!');
        }

        const nextAvatar = currentUser.avatar_url || safeAvatar;
        const nextName = currentUser.full_name || displayName;
        await dbRun(
            db,
            `UPDATE users SET ${providerCol} = ?, avatar_url = ?, full_name = ? WHERE id = ?`,
            [providerId, nextAvatar, nextName, linkUserId]
        );

        const updated = await dbGet(db, `SELECT * FROM users WHERE id = ?`, [linkUserId]);
        return {
            user: formatUserPublic(updated),
            token: 'mock_jwt_token_' + updated.id
        };
    }

    // 2. Sign In / Sign Up Flow: match by provider ID first
    let userRow = await dbGet(db, `SELECT * FROM users WHERE ${providerCol} = ?`, [providerId]);
    if (userRow) {
        const updates = [];
        const params = [];
        if (!userRow.avatar_url && safeAvatar) {
            updates.push('avatar_url = ?');
            params.push(safeAvatar);
        }
        if (!userRow.full_name && displayName) {
            updates.push('full_name = ?');
            params.push(displayName);
        }
        if (updates.length > 0) {
            params.push(userRow.id);
            await dbRun(db, `UPDATE users SET ${updates.join(', ')} WHERE id = ?`, params);
            userRow = await dbGet(db, `SELECT * FROM users WHERE id = ?`, [userRow.id]);
        }
        return {
            user: formatUserPublic(userRow),
            token: 'mock_jwt_token_' + userRow.id
        };
    }

    // 3. Match by verified email (auto-link to existing account with the same email)
    if (cleanEmail && (!isGoogle || emailVerified !== false)) {
        const emailMatch = await dbGet(db, `SELECT * FROM users WHERE LOWER(email) = LOWER(?)`, [cleanEmail]);
        if (emailMatch) {
            const nextAvatar = emailMatch.avatar_url || safeAvatar;
            const nextName = emailMatch.full_name || displayName;
            await dbRun(
                db,
                `UPDATE users SET ${providerCol} = ?, avatar_url = ?, full_name = ? WHERE id = ?`,
                [providerId, nextAvatar, nextName, emailMatch.id]
            );
            const updated = await dbGet(db, `SELECT * FROM users WHERE id = ?`, [emailMatch.id]);
            return {
                user: formatUserPublic(updated),
                token: 'mock_jwt_token_' + updated.id
            };
        }
    }

    // 4. Create new user linked to real Google/Facebook account
    const newId = uuidv4();
    const finalEmail = cleanEmail || `${providerSlug}_${providerId}@${providerSlug}.giftspace.local`;
    await dbRun(
        db,
        `INSERT INTO users (id, email, password_hash, full_name, avatar_url, ${providerCol}, auth_provider) VALUES (?, ?, '', ?, ?, ?, ?)`,
        [newId, finalEmail, displayName, safeAvatar, providerId, providerSlug]
    );
    const created = await dbGet(db, `SELECT * FROM users WHERE id = ?`, [newId]);
    return {
        user: formatUserPublic(created),
        token: 'mock_jwt_token_' + created.id
    };
}

function redirectToFrontendCallback(res, openerOrigin, params) {
    const query = new URLSearchParams(params).toString();
    res.redirect(`${openerOrigin}/oauth-callback.html?${query}`);
}

function registerOAuthRoutes(app, db) {
    // Public status endpoint (never exposes secrets)
    app.get('/api/auth/status', (req, res) => {
        const g = getOAuthCredentials('google');
        const f = getOAuthCredentials('facebook');
        res.json({
            google: {
                configured: Boolean(g.clientId && g.clientSecret),
                callbackUri: getCallbackUri('google', req)
            },
            facebook: {
                configured: Boolean(f.clientId && f.clientSecret),
                callbackUri: getCallbackUri('facebook', req)
            }
        });
    });

    // Single-use exchange endpoint on frontend origin
    app.get('/api/auth/exchange', (req, res) => {
        pruneExpiredStores();
        const key = String(req.query.key || '');
        const entry = oauthExchangeStore.get(key);
        if (!entry) {
            return res.status(400).json({ success: false, message: 'Mã phiên đăng nhập OAuth đã hết hạn hoặc không hợp lệ.' });
        }
        oauthExchangeStore.delete(key);
        res.json(entry);
    });

    // Start Google or Facebook OAuth 2.0 flow
    app.get('/api/auth/:provider', async (req, res) => {
        const provider = String(req.params.provider || '').toLowerCase();
        if (provider !== 'google' && provider !== 'facebook') {
            return res.status(404).json({ error: 'Unsupported OAuth provider' });
        }

        const providerLabel = provider === 'google' ? 'Google' : 'Facebook';
        const creds = getOAuthCredentials(provider);
        const callbackUri = getCallbackUri(provider, req);
        const openerOrigin = resolveSafeOrigin(req.query.origin, req);

        if (!creds.clientId || !creds.clientSecret) {
            return res.status(200).send(renderMissingConfigPage(providerLabel, callbackUri, openerOrigin));
        }

        const mode = req.query.mode === 'link' ? 'link' : 'login';
        let linkUserId = null;
        if (mode === 'link') {
            const requestedId = String(req.query.user_id || '').trim();
            const token = String(req.query.token || '').trim();
            if (!requestedId || token !== `mock_jwt_token_${requestedId}`) {
                return redirectToFrontendCallback(res, openerOrigin, {
                    error: 'Phiên đăng nhập không hợp lệ để liên kết tài khoản. Vui lòng đăng nhập lại.'
                });
            }
            linkUserId = requestedId;
        }

        pruneExpiredStores();
        const state = crypto.randomBytes(24).toString('hex');
        const returnTo = typeof req.query.return_to === 'string' && !req.query.return_to.startsWith('http')
            ? req.query.return_to
            : (mode === 'link' ? 'userprofile.html' : 'index.html');

        oauthStateStore.set(state, {
            provider,
            mode,
            linkUserId,
            openerOrigin,
            redirectUri: callbackUri,
            returnTo,
            createdAt: Date.now()
        });

        if (provider === 'google') {
            const authParams = new URLSearchParams({
                client_id: creds.clientId,
                redirect_uri: callbackUri,
                response_type: 'code',
                scope: 'openid email profile',
                access_type: 'online',
                prompt: 'select_account',
                state
            });
            return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${authParams.toString()}`);
        }

        const fbParams = new URLSearchParams({
            client_id: creds.clientId,
            redirect_uri: callbackUri,
            scope: 'email,public_profile',
            response_type: 'code',
            auth_type: 'rerequest',
            state
        });
        return res.redirect(`https://www.facebook.com/v20.0/dialog/oauth?${fbParams.toString()}`);
    });

    // Handle Google or Facebook OAuth 2.0 callback
    app.get('/api/auth/:provider/callback', async (req, res) => {
        const provider = String(req.params.provider || '').toLowerCase();
        if (provider !== 'google' && provider !== 'facebook') {
            return res.status(404).json({ error: 'Unsupported OAuth provider' });
        }

        const providerLabel = provider === 'google' ? 'Google' : 'Facebook';
        const state = String(req.query.state || '');
        const stateData = oauthStateStore.get(state);
        oauthStateStore.delete(state);

        const openerOrigin = stateData ? stateData.openerOrigin : getRequestOrigin(req);

        if (req.query.error) {
            const errDesc = req.query.error_description || req.query.error;
            return redirectToFrontendCallback(res, openerOrigin, {
                error: `Bạn đã hủy hoặc từ chối quyền đăng nhập ${providerLabel} (${errDesc}).`
            });
        }

        if (!stateData || stateData.provider !== provider || (Date.now() - stateData.createdAt > STATE_TTL_MS)) {
            return redirectToFrontendCallback(res, openerOrigin, {
                error: 'Phiên xác thực OAuth đã hết hạn hoặc state không hợp lệ. Vui lòng thử lại.'
            });
        }

        const code = String(req.query.code || '');
        if (!code) {
            return redirectToFrontendCallback(res, openerOrigin, {
                error: `Không nhận được mã xác thực từ ${providerLabel}.`
            });
        }

        const creds = getOAuthCredentials(provider);
        if (!creds.clientId || !creds.clientSecret) {
            return redirectToFrontendCallback(res, openerOrigin, {
                error: `Máy chủ chưa được cấu hình khóa OAuth cho ${providerLabel}.`
            });
        }

        try {
            let profilePayload;

            if (provider === 'google') {
                const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: new URLSearchParams({
                        code,
                        client_id: creds.clientId,
                        client_secret: creds.clientSecret,
                        redirect_uri: stateData.redirectUri,
                        grant_type: 'authorization_code'
                    })
                });
                const tokenJson = await tokenRes.json();
                if (!tokenRes.ok || !tokenJson.access_token) {
                    throw new Error(tokenJson.error_description || tokenJson.error || 'Không thể lấy Google access token');
                }

                const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                    headers: { Authorization: `Bearer ${tokenJson.access_token}` }
                });
                const gUser = await userRes.json();
                if (!userRes.ok || !gUser.sub) {
                    throw new Error('Không thể lấy thông tin tài khoản Google của bạn');
                }

                profilePayload = {
                    provider: 'Google',
                    providerId: String(gUser.sub),
                    email: gUser.email,
                    emailVerified: gUser.email_verified,
                    fullName: gUser.name,
                    avatarUrl: gUser.picture || ''
                };
            } else {
                const fbTokenUrl = new URL('https://graph.facebook.com/v20.0/oauth/access_token');
                fbTokenUrl.searchParams.set('client_id', creds.clientId);
                fbTokenUrl.searchParams.set('redirect_uri', stateData.redirectUri);
                fbTokenUrl.searchParams.set('client_secret', creds.clientSecret);
                fbTokenUrl.searchParams.set('code', code);

                const tokenRes = await fetch(fbTokenUrl.toString());
                const tokenJson = await tokenRes.json();
                if (!tokenRes.ok || !tokenJson.access_token) {
                    throw new Error(tokenJson.error?.message || 'Không thể lấy Facebook access token');
                }

                const fbUserUrl = new URL('https://graph.facebook.com/v20.0/me');
                fbUserUrl.searchParams.set('fields', 'id,name,email,picture.type(large)');
                fbUserUrl.searchParams.set('access_token', tokenJson.access_token);

                const userRes = await fetch(fbUserUrl.toString());
                const fbUser = await userRes.json();
                if (!userRes.ok || !fbUser.id) {
                    throw new Error(fbUser.error?.message || 'Không thể lấy thông tin tài khoản Facebook của bạn');
                }

                profilePayload = {
                    provider: 'Facebook',
                    providerId: String(fbUser.id),
                    email: fbUser.email || '',
                    emailVerified: Boolean(fbUser.email),
                    fullName: fbUser.name,
                    avatarUrl: fbUser.picture?.data?.url || ''
                };
            }

            const result = await upsertOrLinkOAuthUser(db, {
                ...profilePayload,
                mode: stateData.mode,
                linkUserId: stateData.linkUserId
            });

            const exchangeKey = crypto.randomBytes(24).toString('hex');
            oauthExchangeStore.set(exchangeKey, {
                success: true,
                mode: stateData.mode,
                provider: providerLabel,
                user: result.user,
                token: result.token,
                returnTo: stateData.returnTo,
                createdAt: Date.now()
            });

            return redirectToFrontendCallback(res, openerOrigin, { exchange: exchangeKey });
        } catch (err) {
            console.error(`[OAuth ${providerLabel}] Callback error:`, err);
            return redirectToFrontendCallback(res, openerOrigin, {
                error: err.message || `Lỗi xác thực ${providerLabel}.`
            });
        }
    });

    // Unlink Google or Facebook from an authenticated user account
    app.post('/api/users/:id/unlink-social', async (req, res) => {
        const userIdOrEmail = req.params.id;
        const { provider, token } = req.body || {};
        const cleanProv = String(provider || '').toLowerCase();
        if (cleanProv !== 'google' && cleanProv !== 'facebook') {
            return res.status(400).json({ success: false, message: 'Nhà cung cấp không hợp lệ.' });
        }

        try {
            const row = await dbGet(db, 'SELECT * FROM users WHERE id = ? OR email = ?', [userIdOrEmail, userIdOrEmail]);
            if (!row) {
                return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản người dùng!' });
            }

            const authHeader = req.headers.authorization || '';
            const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
            const providedToken = (token || bearer || '').trim();
            if (providedToken !== `mock_jwt_token_${row.id}`) {
                return res.status(401).json({ success: false, message: 'Phiên đăng nhập không hợp lệ!' });
            }

            const hasPassword = Boolean(row.password_hash && row.password_hash.length > 0);
            const otherLinked = cleanProv === 'google' ? Boolean(row.facebook_id) : Boolean(row.google_id);

            if (!hasPassword && !otherLinked) {
                return res.status(400).json({
                    success: false,
                    message: 'Bạn cần thiết lập mật khẩu đăng nhập (hoặc liên kết phương thức khác) trước khi hủy liên kết tài khoản này để tránh mất quyền truy cập.'
                });
            }

            const col = cleanProv === 'google' ? 'google_id' : 'facebook_id';
            await dbRun(db, `UPDATE users SET ${col} = NULL WHERE id = ?`, [row.id]);
            const updated = await dbGet(db, 'SELECT * FROM users WHERE id = ?', [row.id]);
            res.json({
                success: true,
                user: formatUserPublic(updated),
                message: `Đã hủy liên kết tài khoản ${cleanProv === 'google' ? 'Google' : 'Facebook'} thành công.`
            });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    });
}

module.exports = {
    registerOAuthRoutes,
    formatUserPublic
};
