const crypto = require('node:crypto');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {
    EmailDeliveryError,
    sendNewsletterWelcomeEmail,
    sendPasswordResetEmail,
    validateEmailConfiguration
} = require('./password-reset-email');

const ROOT = __dirname;
const USERS_FILE = path.join(ROOT, 'Front-end', 'data', 'users.json');
const PORT = Number(process.env.PORT) || 3002;
const DATABASE_ENABLED = process.env.VERCEL === '1' || process.env.TRAVELX_USE_DATABASE === '1';
const PASSWORD_ITERATIONS = 210000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TEMP_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 30 * 60 * 1000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const sessions = new Map();
const resetTokens = new Map();
let userWrites = Promise.resolve();
let databasePool;

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function sendJson(response, status, value, headers = {}) {
    response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...headers
    });
    response.end(JSON.stringify(value));
}

async function readJsonBody(request) {
    if (request.body && typeof request.body === 'object' && !Buffer.isBuffer(request.body)) {
        if (Array.isArray(request.body)) throw new HttpError(400, 'A JSON object is required.');
        return request.body;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request body is too large.');
        chunks.push(chunk);
    }
    try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new HttpError(400, 'A JSON object is required.');
        }
        return body;
    } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(400, 'Request body must be valid JSON.');
    }
}

async function readUsers() {
    if (DATABASE_ENABLED) {
        const pool = await getDatabasePool();
        let result;
        try {
            result = await pool.query(
                'SELECT users FROM travelxv2_auth_state WHERE singleton = TRUE'
            );
        } catch (error) {
            if (error.code === '42P01') {
                throw new HttpError(503, 'Login database is missing its schema. Run npm run db:migrate.');
            }
            throw error;
        }
        if (!result.rows[0]) throw new Error('TravelX database is not initialized; run npm run db:migrate.');
        return result.rows[0].users;
    }
    let contents;
    try {
        contents = await fs.readFile(USERS_FILE, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
    }
    const value = JSON.parse(contents);
    if (!Array.isArray(value)) throw new Error('Front-end/data/users.json must contain a JSON array.');
    return value;
}

async function writeUsers(users) {
    const temporaryFile = `${USERS_FILE}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporaryFile, `${JSON.stringify(users, null, 2)}\n`, { encoding: 'utf8' });
    try {
        await fs.rename(temporaryFile, USERS_FILE);
    } catch (error) {
        try {
            await fs.unlink(temporaryFile);
        } catch (cleanupError) {
            if (cleanupError.code !== 'ENOENT') console.error('Could not remove temporary user data file:', cleanupError);
        }
        throw error;
    }
}

function updateUsers(update) {
    const operation = userWrites.then(async () => {
        if (DATABASE_ENABLED) {
            return updateDatabaseState(async state => update(state.users));
        }
        const users = await readUsers();
        const result = await update(users);
        await writeUsers(users);
        return result;
    });
    userWrites = operation.catch(() => {});
    return operation;
}

function getDatabasePool() {
    if (!DATABASE_ENABLED) throw new Error('Database storage is not enabled.');
    if (!process.env.DATABASE_URL) {
        throw new HttpError(503, 'Login is not configured on Vercel. Add DATABASE_URL to the project environment variables.');
    }
    if (!databasePool) {
        const { Pool } = require('pg');
        databasePool = new Pool({
            connectionString: process.env.DATABASE_URL,
            max: 1,
            idleTimeoutMillis: 10_000,
            connectionTimeoutMillis: 5_000
        });
    }
    return databasePool;
}

async function updateDatabaseState(update) {
    const pool = await getDatabasePool();
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(
            'SELECT users, reset_tokens FROM travelxv2_auth_state WHERE singleton = TRUE FOR UPDATE'
        );
        if (!result.rows[0]) throw new Error('TravelX database is not initialized; run npm run db:migrate.');
        const state = result.rows[0];
        const value = await update(state);
        await client.query(
            `UPDATE travelxv2_auth_state
             SET users = $1::jsonb, reset_tokens = $2::jsonb, updated_at = NOW()
             WHERE singleton = TRUE`,
            [JSON.stringify(state.users), JSON.stringify(state.reset_tokens)]
        );
        await client.query('COMMIT');
        return value;
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '42P01') {
            throw new HttpError(503, 'Login database is missing its schema. Run npm run db:migrate.');
        }
        throw error;
    } finally {
        client.release();
    }
}

async function saveResetToken(token, reset) {
    if (!DATABASE_ENABLED) {
        resetTokens.set(token, reset);
        return;
    }
    await updateDatabaseState(state => {
        state.reset_tokens[token] = reset;
    });
}

async function readResetToken(token) {
    if (!DATABASE_ENABLED) return resetTokens.get(token);
    const pool = await getDatabasePool();
    let result;
    try {
        result = await pool.query(
            'SELECT reset_tokens -> $1 AS reset FROM travelxv2_auth_state WHERE singleton = TRUE',
            [token]
        );
    } catch (error) {
        if (error.code === '42P01') {
            throw new HttpError(503, 'Login database is missing its schema. Run npm run db:migrate.');
        }
        throw error;
    }
    return result.rows[0]?.reset || undefined;
}

async function deleteResetToken(token) {
    if (!DATABASE_ENABLED) {
        resetTokens.delete(token);
        return;
    }
    await updateDatabaseState(state => {
        delete state.reset_tokens[token];
    });
}

function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
}

function validEmail(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function passwordRecord(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    return new Promise((resolve, reject) => {
        crypto.pbkdf2(password, salt, PASSWORD_ITERATIONS, 32, 'sha256', (error, derivedKey) => {
            if (error) return reject(error);
            resolve({ passwordSalt: salt, passwordHash: derivedKey.toString('hex') });
        });
    });
}

function verifyPassword(password, salt, expectedHash) {
    return new Promise((resolve, reject) => {
        crypto.pbkdf2(password, salt, PASSWORD_ITERATIONS, 32, 'sha256', (error, derivedKey) => {
            if (error) return reject(error);
            const expected = Buffer.from(expectedHash, 'hex');
            resolve(expected.length === derivedKey.length && crypto.timingSafeEqual(derivedKey, expected));
        });
    });
}

function publicUser(user) {
    const safeUser = { ...user };
    delete safeUser.password;
    delete safeUser.passwordSalt;
    delete safeUser.passwordHash;
    delete safeUser.sessions;
    return safeUser;
}

function sessionToken(request) {
    return (request.headers.cookie || '')
        .split(';')
        .map(part => part.trim())
        .find(part => part.startsWith('travelx_session='))
        ?.slice('travelx_session='.length);
}

async function createSession(email, rememberMe = false) {
    const token = crypto.randomBytes(32).toString('hex');
    if (DATABASE_ENABLED) {
        await updateUsers(users => {
            const user = users.find(item => normalizeEmail(item.email) === email);
            if (!user) throw new HttpError(401, 'Please sign in again to continue.');
            const now = Date.now();
            user.sessions = (user.sessions || []).filter(item => item.expiresAt > now);
            user.sessions.push({
                tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
                expiresAt: now + (rememberMe ? SESSION_TTL_MS : TEMP_SESSION_TTL_MS)
            });
        });
        const maxAge = rememberMe ? `; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}` : '';
        return `travelx_session=${token}; HttpOnly; SameSite=Strict; Path=/${maxAge}; Secure`;
    }
    if (rememberMe) {
        await updateUsers(users => {
            const user = users.find(item => normalizeEmail(item.email) === email);
            if (!user) throw new HttpError(401, 'Please sign in again to continue.');
            const now = Date.now();
            user.sessions = (user.sessions || []).filter(item => item.expiresAt > now);
            user.sessions.push({
                tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
                expiresAt: now + SESSION_TTL_MS
            });
        });
        return `travelx_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
    }
    sessions.set(token, { email, expiresAt: Date.now() + TEMP_SESSION_TTL_MS });
    return `travelx_session=${token}; HttpOnly; SameSite=Strict; Path=/`;
}

async function sessionEmail(request) {
    const token = sessionToken(request);
    if (!token) return null;
    const session = token && sessions.get(token);
    if (session) {
        if (session.expiresAt > Date.now()) return session.email;
        sessions.delete(token);
    }
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const user = (await readUsers()).find(item =>
        (item.sessions || []).some(saved => saved.tokenHash === tokenHash && saved.expiresAt > Date.now())
    );
    return user ? normalizeEmail(user.email) : null;
}

async function register(body, response) {
    const name = String(body.name || '').trim();
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');
    if (!name || name.length > 150) throw new HttpError(400, 'Enter a name of 1 to 150 characters.');
    if (!validEmail(email)) throw new HttpError(400, 'Enter a valid email address.');
    if (password.length < 8) throw new HttpError(400, 'Choose a password with at least 8 characters.');

    const credentials = await passwordRecord(password);
    const user = await updateUsers(users => {
        if (users.some(item => normalizeEmail(item.email) === email)) {
            throw new HttpError(409, 'An account with this email already exists.');
        }
        const created = {
            id: crypto.randomUUID(),
            name,
            email,
            ...credentials,
            country: '',
            phone: '',
            avatar: 'photo-1534528741775-53994a69daeb',
            favorites: [],
            bookings: []
        };
        users.push(created);
        return publicUser(created);
    });
    sendJson(response, 201, { user }, { 'Set-Cookie': await createSession(email) });
}

async function login(body, response) {
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');
    if (!validEmail(email) || !password) throw new HttpError(400, 'Enter your email and password.');

    const user = await updateUsers(async users => {
        const found = users.find(item => normalizeEmail(item.email) === email);
        let matches = false;
        if (found && typeof found.passwordSalt === 'string' && typeof found.passwordHash === 'string') {
            matches = await verifyPassword(password, found.passwordSalt, found.passwordHash);
        } else if (found && typeof found.password === 'string') {
            matches = found.password === password;
            if (matches) {
                Object.assign(found, await passwordRecord(password));
                delete found.password;
            }
        }
        if (!matches) throw new HttpError(401, 'Email or password is incorrect.');
        return publicUser(found);
    });
    sendJson(response, 200, { user }, { 'Set-Cookie': await createSession(email, body.rememberMe === true) });
}

async function requestPasswordReset(body, response) {
    const email = normalizeEmail(body.email);
    if (!validEmail(email)) throw new HttpError(400, 'Enter a valid email address.');
    if (DATABASE_ENABLED) validateEmailConfiguration();
    const users = await readUsers();
    const userExists = users.some(user => normalizeEmail(user.email) === email);

    if (DATABASE_ENABLED) {
        if (!userExists) {
            sendJson(response, 200, { success: true });
            return;
        }
        const token = crypto.randomBytes(32).toString('hex');
        await saveResetToken(token, { email, expiresAt: Date.now() + RESET_TTL_MS });
        try {
            await sendPasswordResetEmail(email, token);
        } catch (error) {
            await deleteResetToken(token);
            if (error instanceof EmailDeliveryError) {
                throw new HttpError(error.status, error.message);
            }
            throw error;
        }
        sendJson(response, 200, { success: true });
        return;
    }

    if (!userExists) {
        sendJson(response, 200, { success: true });
        return;
    }
    const token = crypto.randomBytes(32).toString('hex');
    await saveResetToken(token, { email, expiresAt: Date.now() + RESET_TTL_MS });
    sendJson(response, 200, { token });
}

async function subscribeNewsletter(body, response) {
    const email = normalizeEmail(body.email);
    if (!validEmail(email) || email.length > 254) {
        throw new HttpError(400, 'Enter a valid email address.');
    }
    if (!DATABASE_ENABLED) {
        sendJson(response, 200, { success: true, localOnly: true });
        return;
    }

    const pool = await getDatabasePool();
    try {
        await pool.query(
            `INSERT INTO public.newsletter_subscribers (email, source)
             VALUES ($1, 'website')
             ON CONFLICT (lower(email)) DO UPDATE
             SET is_active = TRUE,
                 subscribed_at = CASE
                     WHEN public.newsletter_subscribers.is_active
                     THEN public.newsletter_subscribers.subscribed_at
                     ELSE NOW()
                 END,
             unsubscribed_at = NULL`,
            [email]
        );
    } catch (error) {
        if (error.code === '42P01') {
            throw new HttpError(503, 'Newsletter storage is missing its schema. Run npm run db:migrate.');
        }
        throw error;
    }

    const emailHash = crypto.createHash('sha256').update(email).digest('hex');
    await sendNewsletterWelcomeEmail(email, emailHash);
    sendJson(response, 200, { success: true, emailSent: true });
}

async function resetPassword(body, response) {
    const token = String(body.token || '');
    const password = String(body.password || '');
    const reset = await readResetToken(token);
    if (!reset || reset.expiresAt <= Date.now()) {
        await deleteResetToken(token);
        throw new HttpError(400, 'This reset link is invalid or expired.');
    }
    if (password.length < 8) throw new HttpError(400, 'Choose a password with at least 8 characters.');
    const credentials = await passwordRecord(password);
    await updateUsers(users => {
        const user = users.find(item => normalizeEmail(item.email) === reset.email);
        if (!user) throw new HttpError(400, 'This reset link is invalid or expired.');
        Object.assign(user, credentials);
        delete user.password;
    });
    await deleteResetToken(token);
    sendJson(response, 200, { success: true });
}

async function updateProfile(body, email, response) {
    const name = String(body.name || '').trim();
    const phone = String(body.phone || '').trim();
    const country = String(body.country || '').trim();
    const avatar = String(body.avatar || '');
    if (!name || name.length > 150) throw new HttpError(400, 'Enter a name of 1 to 150 characters.');
    if (phone.length > 40 || country.length > 100) throw new HttpError(400, 'Profile details exceed the allowed length.');
    if (avatar.length > 6 * 1024 * 1024 || (avatar && !/^data:image\/(?:jpeg|png|webp);base64,/.test(avatar) && !/^[a-zA-Z0-9-]+$/.test(avatar))) {
        throw new HttpError(400, 'Choose a supported profile image.');
    }
    const user = await updateUsers(users => {
        const found = users.find(item => normalizeEmail(item.email) === email);
        if (!found) throw new HttpError(401, 'Please sign in again to continue.');
        Object.assign(found, { name, phone, country, avatar });
        return publicUser(found);
    });
    sendJson(response, 200, { user });
}

async function syncAccount(body, email, response) {
    const favorites = body.favorites;
    const bookings = body.bookings;
    if (!Array.isArray(favorites) || favorites.length > 1000 || !favorites.every(item => typeof item === 'string' && item.length <= 100)) {
        throw new HttpError(400, 'Favorites data is invalid.');
    }
    if (!Array.isArray(bookings) || bookings.length > 1000 || !bookings.every(item => item && typeof item === 'object' && !Array.isArray(item))) {
        throw new HttpError(400, 'Bookings data is invalid.');
    }
    await updateUsers(users => {
        const user = users.find(item => normalizeEmail(item.email) === email);
        if (!user) throw new HttpError(401, 'Please sign in again to continue.');
        user.favorites = [...new Set(favorites)];
        user.bookings = bookings;
    });
    sendJson(response, 200, { success: true });
}

async function handleApi(request, response, pathname) {
    if (request.method !== 'POST') {
        sendJson(response, 405, { error: 'Method not allowed.' }, { Allow: 'POST' });
        return;
    }
    const body = await readJsonBody(request);
    if (pathname === '/api/auth/register') return register(body, response);
    if (pathname === '/api/auth/login') return login(body, response);
    if (pathname === '/api/auth/forgot-password') return requestPasswordReset(body, response);
    if (pathname === '/api/newsletter/subscribe') return subscribeNewsletter(body, response);
    if (pathname === '/api/auth/reset-password') return resetPassword(body, response);
    if (pathname === '/api/auth/logout') {
        const token = sessionToken(request);
        if (token && !sessions.delete(token)) {
            const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
            await updateUsers(users => {
                for (const user of users) {
                    if (Array.isArray(user.sessions)) {
                        user.sessions = user.sessions.filter(saved => saved.tokenHash !== tokenHash);
                    }
                }
            });
        }
        sendJson(response, 200, { success: true }, { 'Set-Cookie': 'travelx_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
        return;
    }
    if (pathname === '/api/auth/session') {
        const email = await sessionEmail(request);
        const user = email && (await readUsers()).find(item => normalizeEmail(item.email) === email);
        if (!user) throw new HttpError(401, 'Please sign in again to continue.');
        sendJson(response, 200, { user: publicUser(user) });
        return;
    }
    const email = await sessionEmail(request);
    if (!email) throw new HttpError(401, 'Please sign in again to continue.');
    if (pathname === '/api/account/profile') return updateProfile(body, email, response);
    if (pathname === '/api/account/sync') return syncAccount(body, email, response);
    sendJson(response, 404, { error: 'API route not found.' });
}

function contentType(filePath) {
    const types = {
        '.css': 'text/css; charset=utf-8',
        '.html': 'text/html; charset=utf-8',
        '.jpeg': 'image/jpeg',
        '.jpg': 'image/jpeg',
        '.js': 'text/javascript; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.mp4': 'video/mp4',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
        '.webp': 'image/webp'
    };
    return types[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

async function serveStatic(request, response, pathname) {
    let decodedPath;
    try {
        decodedPath = decodeURIComponent(pathname);
    } catch {
        sendJson(response, 400, { error: 'Invalid URL path.' });
        return;
    }
    const relativePath = decodedPath.replace(/^[/\\]+/, '') || 'index.html';
    const filePath = path.resolve(ROOT, relativePath);
    const relativeToRoot = path.relative(ROOT, filePath);
    if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
        sendJson(response, 403, { error: 'Forbidden.' });
        return;
    }
    if (relativeToRoot.toLowerCase() === path.join('Front-end', 'data', 'users.json').toLowerCase()) {
        sendJson(response, 404, { error: 'Not found.' });
        return;
    }
    try {
        const stat = await fs.stat(filePath);
        if (!stat.isFile()) {
            sendJson(response, 404, { error: 'Not found.' });
            return;
        }
        response.writeHead(200, {
            'Content-Type': contentType(filePath),
            'Content-Length': stat.size,
            'Cache-Control': ['.html', '.css', '.js', '.json'].includes(path.extname(filePath).toLowerCase())
                ? 'no-cache, no-store, must-revalidate'
                : 'public, max-age=300'
        });
        if (request.method === 'HEAD') response.end();
        else fsSync.createReadStream(filePath).pipe(response);
    } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
            sendJson(response, 404, { error: 'Not found.' });
            return;
        }
        throw error;
    }
}

async function handleRequest(request, response) {
    try {
        const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
        if (pathname.startsWith('/api/')) {
            await handleApi(request, response, pathname);
            return;
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
            sendJson(response, 405, { error: 'Method not allowed.' }, { Allow: 'GET, HEAD' });
            return;
        }
        await serveStatic(request, response, pathname);
    } catch (error) {
        const status = error instanceof HttpError || error instanceof EmailDeliveryError ? error.status : 500;
        if (status === 500) console.error('TravelX local server error:', error);
        if (!response.headersSent) sendJson(response, status, { error: status === 500 ? 'The local data server could not complete the request.' : error.message });
        else response.destroy(error);
    }
}

if (require.main === module) {
    http.createServer(handleRequest).listen(PORT, '127.0.0.1', () => {
        console.log(`TravelX is running at http://127.0.0.1:${PORT}/`);
        console.log('Account data is stored in Front-end/data/users.json and mirrored in browser localStorage.');
    });
}

module.exports = handleRequest;
