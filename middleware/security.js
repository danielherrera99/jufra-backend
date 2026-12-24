// Middleware de seguridad HTTP, CORS restrictivo y Rate Limiting

const rateBuckets = new Map();

function normalizeOrigin(origin) {
    return String(origin || '').trim().replace(/\/+$/, '').toLowerCase();
}

const allowedOrigins = new Set([
    'https://jufrapomalca.vercel.app',
    'https://jufrapomalca.onrender.com',
    ...(process.env.FRONTEND_URL
        ? String(process.env.FRONTEND_URL)
              .split(',')
              .map((u) => normalizeOrigin(u))
              .filter(Boolean)
        : []),
    ...(process.env.CORS_ALLOWED_ORIGINS
        ? String(process.env.CORS_ALLOWED_ORIGINS)
              .split(',')
              .map((u) => normalizeOrigin(u))
              .filter(Boolean)
        : [])
]);

function isOriginAllowed(origin) {
    // Apps móviles nativas (React Native / Expo), curl y Vercel crons no envían cabecera Origin
    if (!origin) return true;
    const normalized = normalizeOrigin(origin);
    if (allowedOrigins.has(normalized)) return true;

    // Permitir vistas previas de Vercel del propio proyecto y desarrollo local
    if (/^https:\/\/jufrapomalca(-[a-z0-9-]+)?\.vercel\.app$/.test(normalized)) {
        return true;
    }
    if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized)) {
        return true;
    }
    return false;
}

const corsOptions = {
    origin(origin, callback) {
        if (isOriginAllowed(origin)) {
            return callback(null, true);
        }
        return callback(new Error('Origen no permitido por política CORS'));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86400
};

function securityHeaders(req, res, next) {
    res.removeHeader('X-Powered-By');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-XSS-Protection', '0');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
}

function getClientIp(req) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
        return xff.split(',')[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
}

function cleanupExpiredBuckets(now) {
    if (rateBuckets.size < 500) return;
    for (const [key, entry] of rateBuckets.entries()) {
        if (now >= entry.resetAt) {
            rateBuckets.delete(key);
        }
    }
}

function createRateLimiter({
    windowMs = 15 * 60 * 1000,
    max = 100,
    keyPrefix = 'global',
    message = 'Demasiadas solicitudes desde esta red. Intenta nuevamente en unos minutos.'
} = {}) {
    return (req, res, next) => {
        const now = Date.now();
        cleanupExpiredBuckets(now);

        const clientKey = `${keyPrefix}:${getClientIp(req)}`;
        let entry = rateBuckets.get(clientKey);
        if (!entry || now >= entry.resetAt) {
            entry = { count: 0, resetAt: now + windowMs };
            rateBuckets.set(clientKey, entry);
        }

        entry.count += 1;
        const remaining = Math.max(0, max - entry.count);
        res.setHeader('X-RateLimit-Limit', String(max));
        res.setHeader('X-RateLimit-Remaining', String(remaining));

        if (entry.count > max) {
            const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
            res.setHeader('Retry-After', String(retryAfterSec));
            return res.status(429).json({
                success: false,
                message
            });
        }

        next();
    };
}

module.exports = {
    corsOptions,
    securityHeaders,
    createRateLimiter
};
