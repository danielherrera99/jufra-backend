const express = require('express');
const router = express.Router();
const MetricaSocial = require('../models/MetricaSocial');
const PublicacionSocial = require('../models/PublicacionSocial');
const { proteger, autorizarRoles } = require('../middleware/auth');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const { CloudinaryStorage } = require('multer-storage-cloudinary');

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
});

const storage = new CloudinaryStorage({
    cloudinary,
    params: {
        folder: 'jufra_redes',
        allowed_formats: ['jpg', 'png', 'jpeg', 'webp'],
        public_id: () => `social-${Date.now()}-${Math.floor(Math.random() * 1000)}`
    }
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });

// Obtener todas las métricas sociales
router.get('/', async (req, res) => {
    try {
        const metricas = await MetricaSocial.find().sort({ fecha: 1 });
        
        // Agrupar por plataforma para que sea fácil consumirlo en el frontend
        const agrupado = {
            facebook: metricas.filter(m => m.plataforma === 'facebook'),
            youtube: metricas.filter(m => m.plataforma === 'youtube'),
            web: metricas.filter(m => m.plataforma === 'web'),
            tiktok: metricas.filter(m => m.plataforma === 'tiktok'),
            instagram: metricas.filter(m => m.plataforma === 'instagram')
        };
        
        res.json({
            success: true,
            data: agrupado
        });
    } catch (error) {
        console.error('Error al obtener métricas:', error);
        res.status(500).json({ success: false, message: 'Error del servidor' });
    }
});

// Obtener resumen/listado general de publicaciones curables (conteos + activas)
router.get('/publicaciones', async (req, res) => {
    try {
        const db = require('../db');
        const allRes = await db.raw(`
            SELECT *
            FROM publicaciones_sociales
            ORDER BY fecha_publicacion DESC NULLS LAST, id DESC
            LIMIT 200
        `);
        const rows = allRes.rows || allRes;
        const counts = { tiktok: 0, instagram: 0, youtube: 0, facebook: 0 };
        rows.forEach((p) => {
            const key = String(p.plataforma || '').toLowerCase();
            if (counts[key] !== undefined) counts[key] += 1;
        });

        res.json({
            success: true,
            data: rows,
            counts
        });
    } catch (error) {
        console.error('Error al listar publicaciones sociales:', error);
        res.status(500).json({ success: false, message: 'Error del servidor' });
    }
});

// Crear una publicación social manualmente (curable en el portal y rankings)
router.post('/publicaciones', proteger, autorizarRoles('admin', 'consejo'), upload.single('imagen_file'), async (req, res) => {
    try {
        const db = require('../db');
        const plataforma = String(req.body.plataforma || 'instagram').toLowerCase().trim();
        const titulo = String(req.body.titulo || req.body.content || '').trim();
        const url = String(req.body.url || req.body.link || '').trim() || '#';
        const imagenUrl = req.file ? req.file.path : (String(req.body.imagen_url || req.body.image_url || '').trim() || null);
        const vistas = Number.parseInt(req.body.vistas, 10) || 0;
        const likes = Number.parseInt(req.body.likes, 10) || 0;
        const comentarios = Number.parseInt(req.body.comentarios, 10) || 0;
        const activo = req.body.activo === undefined ? true : (req.body.activo === 'true' || req.body.activo === true);
        const mostrarEnTodos = req.body.mostrar_en_todos === 'true' || req.body.mostrar_en_todos === true || req.body.mostrarEnTodos === 'true' || req.body.mostrarEnTodos === true;
        const postId = `manual-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

        if (!titulo) {
            return res.status(400).json({ success: false, message: 'El título o descripción es obligatorio' });
        }

        const [inserted] = await db('publicaciones_sociales')
            .insert({
                plataforma,
                post_id: postId,
                url,
                titulo,
                fecha_publicacion: new Date(),
                vistas,
                likes,
                comentarios,
                imagen_url: imagenUrl,
                activo,
                mostrar_en_todos: mostrarEnTodos
            })
            .returning('*');

        res.status(201).json({ success: true, data: inserted });
    } catch (error) {
        console.error('Error al crear publicación social:', error);
        res.status(500).json({ success: false, message: 'Error al guardar publicación social' });
    }
});

// Obtener las últimas publicaciones de una plataforma específica
router.get('/publicaciones/:plataforma', async (req, res) => {
    try {
        const { plataforma } = req.params;
        const limit = parseInt(req.query.limit) || 15;
        
        const posts = await PublicacionSocial.find({ plataforma })
            .sort({ fechaPublicacion: -1 })
            .limit(limit);
            
        res.json({
            success: true,
            data: posts
        });
    } catch (error) {
        console.error(`Error al obtener publicaciones de ${req.params.plataforma}:`, error);
        res.status(500).json({ success: false, message: 'Error del servidor' });
    }
});

// Obtener las publicaciones con mayor interacción general
router.get('/top', async (req, res) => {
    try {
        const db = require('../db');
        const limit = parseInt(req.query.limit) || 5;
        
        // Sumamos likes y comentarios para determinar el "engagement". 
        // Se manejan nulos con COALESCE.
        const result = await db.raw(`
            SELECT plataforma, titulo, url, vistas, likes, comentarios, fecha_publicacion, imagen_url
            FROM publicaciones_sociales
            ORDER BY (COALESCE(likes, 0) + COALESCE(comentarios, 0) * 2 + COALESCE(vistas, 0) / 100) DESC
            LIMIT ?
        `, [limit]);
        
        const topPosts = result.rows || result;
        
        res.json({
            success: true,
            data: topPosts
        });
    } catch (error) {
        console.error('Error al obtener top publicaciones:', error);
        res.status(500).json({ success: false, message: 'Error del servidor' });
    }
});

// Actualizar estado 'activo' y/o 'mostrar_en_todos' de una publicación raspada
router.put('/publicaciones/:post_id', async (req, res) => {
    try {
        const { post_id } = req.params;
        const db = require('../db');
        const updates = {};
        
        if (req.body.activo !== undefined) {
            updates.activo = req.body.activo === 'true' || req.body.activo === true;
        }
        if (req.body.mostrar_en_todos !== undefined) {
            updates.mostrar_en_todos = req.body.mostrar_en_todos === 'true' || req.body.mostrar_en_todos === true;
        }

        if (Object.keys(updates).length > 0) {
            await db('publicaciones_sociales').where('post_id', post_id).update(updates);
        }
        
        res.json({ success: true, message: 'Estado actualizado' });
    } catch (error) {
        console.error('Error al actualizar publicacion:', error);
        res.status(500).json({ success: false, message: 'Error del servidor' });
    }
});

// Ruta para forzar actualización manual de métricas (por si el administrador quiere refrescar)
router.post('/sync', async (req, res) => {
    const { fetchMetaStats, fetchYouTubeStats, fetchAnalyticsStats, fetchTikTokStats, fetchInstagramStats, fetchFacebookPosts, fetchInstagramPosts, fetchYouTubeVideos, fetchTikTokVideos } = require('../services/socialMedia');
    const db = require('../db');
    
    try {
        const fb = await fetchMetaStats();
        const ig = await fetchInstagramStats();
        const yt = await fetchYouTubeStats();
        const ga = await fetchAnalyticsStats();
        const tk = await fetchTikTokStats();
        
        const fechaActual = new Date().toISOString().split('T')[0];
        const resultados = [fb, ig, yt, ga, tk];
        
        for (const r of resultados) {
            if (r.success) {
                // Borrar si ya existe una métrica para hoy de esa plataforma (para no duplicar)
                const existentes = await MetricaSocial.find({ fecha: fechaActual, plataforma: r.plataforma });
                for (const ex of existentes) {
                    await ex.deleteOne();
                }
                
                await MetricaSocial.create({
                    fecha: fechaActual,
                    plataforma: r.plataforma,
                    seguidores: r.seguidores,
                    alcance: r.alcance,
                    interacciones: r.interacciones
                });
            }
        }
        
        // Sincronizar posts
        const postsFb = await fetchFacebookPosts();
        const postsIg = await fetchInstagramPosts();
        const postsYt = await fetchYouTubeVideos();
        const postsTk = await fetchTikTokVideos();
        
        const listadosPosts = [postsFb, postsIg, postsYt, postsTk];
        
        for (const listado of listadosPosts) {
            if (listado.success && listado.data && listado.data.length > 0) {
                for (const post of listado.data) {
                    await db.raw(`
                        INSERT INTO publicaciones_sociales (plataforma, post_id, url, titulo, fecha_publicacion, vistas, likes, comentarios, imagen_url)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT (post_id) 
                        DO UPDATE SET 
                            vistas = EXCLUDED.vistas,
                            likes = EXCLUDED.likes,
                            comentarios = EXCLUDED.comentarios,
                            imagen_url = EXCLUDED.imagen_url,
                            updated_at = NOW()
                    `, [post.plataforma, post.post_id, post.url, post.titulo, post.fecha_publicacion, post.vistas, post.likes, post.comentarios, post.imagen_url]);
                }
            }
        }
        
        res.json({ success: true, message: 'Métricas y posts actualizados correctamente' });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Error al sincronizar', error: error.message });
    }
});

module.exports = router;
