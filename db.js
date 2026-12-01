const knex = require('knex');
const dotenv = require('dotenv');
const path = require('path');

// Cargar variables de entorno
dotenv.config({ path: path.join(__dirname, '.env') });

// En serverless (Vercel), usar Transaction Mode (puerto 6543) de Supabase Pooler
// para evitar el límite de 15 clientes del modo Session (puerto 5432).
function resolveConnectionString(rawUrl) {
    if (!rawUrl) return rawUrl;
    try {
        const parsed = new URL(rawUrl);
        if (parsed.hostname.includes('pooler.supabase.com') && (!parsed.port || parsed.port === '5432')) {
            parsed.port = '6543';
        }
        return parsed.toString();
    } catch {
        return rawUrl;
    }
}

const db = knex({
    client: 'pg',
    connection: {
        connectionString: resolveConnectionString(process.env.DATABASE_URL),
        ssl: { rejectUnauthorized: false }
    },
    pool: {
        min: 0,
        max: process.env.VERCEL ? 1 : 5,
        createTimeoutMillis: 30000,
        acquireTimeoutMillis: 30000,
        idleTimeoutMillis: process.env.VERCEL ? 5000 : 30000,
        reapIntervalMillis: 1000,
        createRetryIntervalMillis: 200
    }
});

// Probar conexión inicial (solo fuera de Vercel para optimizar cold starts)
if (!process.env.VERCEL) {
    db.raw('SELECT 1')
        .then(() => {
            console.log('✅ Conexión exitosa a Supabase PostgreSQL (vía Knex)');
        })
        .catch((err) => {
            console.error('❌ Error de conexión a Supabase PostgreSQL:', err.message);
        });
}

module.exports = db;
