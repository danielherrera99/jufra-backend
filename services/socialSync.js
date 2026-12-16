const db = require('../db');
const MetricaSocial = require('../models/MetricaSocial');
const {
    fetchMetaStats,
    fetchYouTubeStats,
    fetchAnalyticsStats,
    fetchInstagramStats,
    fetchTikTokStats,
    fetchFacebookPosts,
    fetchInstagramPosts,
    fetchYouTubeVideos,
    fetchTikTokVideos
} = require('./socialMedia');

function getLimaDateISO() {
    // UTC-5 (America/Lima) para que el cron nocturno guarde siempre la fecha local de Perú
    return new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString().split('T')[0];
}

async function syncAllSocialData() {
    const fechaActual = getLimaDateISO();

    // 1. Obtener métricas generales en paralelo para mantenerse dentro del timeout serverless
    const statResults = await Promise.all([
        fetchMetaStats(),
        fetchInstagramStats(),
        fetchYouTubeStats(),
        fetchAnalyticsStats(),
        fetchTikTokStats()
    ]);

    const statsSummary = [];
    for (const r of statResults) {
        if (r.success) {
            const existentes = await MetricaSocial.find({ fecha: fechaActual, plataforma: r.plataforma });
            for (const ex of existentes) {
                await ex.deleteOne();
            }

            await MetricaSocial.create({
                fecha: fechaActual,
                plataforma: r.plataforma,
                seguidores: r.seguidores || 0,
                alcance: r.alcance || 0,
                interacciones: r.interacciones || 0
            });
            statsSummary.push({
                plataforma: r.plataforma,
                success: true,
                seguidores: r.seguidores || 0,
                alcance: r.alcance || 0
            });
        } else {
            statsSummary.push({
                plataforma: r.plataforma,
                success: false,
                error: r.error || 'Error desconocido'
            });
        }
    }

    // 2. Obtener y guardar publicaciones individuales en paralelo
    const postResults = await Promise.all([
        fetchFacebookPosts(),
        fetchInstagramPosts(),
        fetchYouTubeVideos(),
        fetchTikTokVideos()
    ]);

    const postsSummary = [];
    for (const listado of postResults) {
        const plataforma = listado?.plataforma || 'desconocida';
        if (listado?.success && Array.isArray(listado.data)) {
            let saved = 0;
            for (const post of listado.data) {
                await db.raw(`
                    INSERT INTO publicaciones_sociales (plataforma, post_id, url, titulo, fecha_publicacion, vistas, likes, comentarios, imagen_url)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT (post_id)
                    DO UPDATE SET
                        vistas = EXCLUDED.vistas,
                        likes = EXCLUDED.likes,
                        comentarios = EXCLUDED.comentarios,
                        imagen_url = COALESCE(EXCLUDED.imagen_url, publicaciones_sociales.imagen_url),
                        updated_at = NOW()
                `, [
                    post.plataforma,
                    post.post_id,
                    post.url,
                    post.titulo,
                    post.fecha_publicacion,
                    post.vistas || 0,
                    post.likes || 0,
                    post.comentarios || 0,
                    post.imagen_url || null
                ]);
                saved += 1;
            }
            postsSummary.push({ plataforma, success: true, count: saved });
        } else {
            postsSummary.push({
                plataforma,
                success: false,
                count: 0,
                error: listado?.error || 'Error al obtener publicaciones'
            });
        }
    }

    return {
        fecha: fechaActual,
        statsSummary,
        postsSummary
    };
}

module.exports = { syncAllSocialData, getLimaDateISO };
