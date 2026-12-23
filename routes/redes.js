const express = require('express');
const router = express.Router();
const RedSocialPost = require('../models/RedSocialPost');
const { proteger, autorizarRoles } = require('../middleware/auth');
const multer = require('multer');
const path = require('path');
const cloudinary = require('cloudinary').v2;
const { CloudinaryStorage } = require('multer-storage-cloudinary');

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

// Configurar almacenamiento de archivos
// Configurar almacenamiento de archivos en Cloudinary
const storage = new CloudinaryStorage({
  cloudinary: cloudinary,
  params: {
    folder: 'jufra_redes',
    allowed_formats: ['jpg', 'png', 'jpeg'],
    public_id: (req, file) => `redes-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
  },
});

const upload = multer({
    storage: storage,
    limits: { fileSize: 10 * 1024 * 1024 } // 10MB limit
});

const cpUpload = upload.fields([
    { name: 'imagen_file', maxCount: 1 },
    { name: 'author_icon_file', maxCount: 1 }
]);

// @route   GET /api/redes
// @desc    Obtener todas las publicaciones de redes sociales
// @access  Public
router.get('/', async (req, res) => {
    try {
        const posts = await RedSocialPost.find().sort({ created_at: -1 });
        res.json({ success: true, posts });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al obtener publicaciones' });
    }
});

// @route   GET /api/redes/landing
// @desc    Obtener TODAS las publicaciones activas (manuales y raspadas) para la web
// @access  Public
router.get('/landing', async (req, res) => {
    try {
        const db = require('../db');
        
        // 1. Posts manuales
        const manualPosts = await RedSocialPost.find({ $or: [{ activo: true }, { mostrarEnTodos: true }] });
        const activeManual = manualPosts.map(p => ({
            ...p,
            source: 'manual',
            mostrar_en_todos: p.mostrarEnTodos
        }));

        // 2. Posts raspados
        const result = await db.raw('SELECT * FROM publicaciones_sociales WHERE activo = true OR mostrar_en_todos = true');
        const scrapedPosts = result.rows || result; // depends on pg driver

        // 3. Mapear raspados al formato manual
        const mappedScraped = scrapedPosts.map(p => ({
            id: p.post_id,
            post_id: p.post_id,
            source: 'scraped',
            red_social: p.plataforma,
            author_name: 'JUFRA Pomalca',
            author_icon: 'https://jufrapomalca.web.app/logo.png',
            date_text: new Date(p.fecha_publicacion).toLocaleDateString('es-PE', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
            content: p.titulo,
            image_url: p.imagen_url,
            likes: String(p.likes || 0),
            comments: String(p.comentarios || 0),
            vistas: String(p.vistas || 0),
            link: p.url,
            created_at: p.fecha_publicacion,
            activo: p.activo,
            mostrar_en_todos: p.mostrar_en_todos
        }));

        const allPosts = [...activeManual, ...mappedScraped].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

        res.json({ success: true, posts: allPosts });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al obtener publicaciones para landing' });
    }
});

// @route   POST /api/redes
// @desc    Crear una nueva publicación
// @access  Private (Admin/Consejo)
router.post('/', proteger, autorizarRoles('admin', 'consejo'), cpUpload, async (req, res) => {
    try {
        const b = req.body || {};
        const payload = {
            red_social: b.red_social || 'instagram',
            author_name: (b.author_name && b.author_name.trim()) ? b.author_name.trim() : 'JUFRA Pomalca',
            author_icon: b.author_icon || '',
            date_text: (b.date_text && b.date_text.trim())
                ? b.date_text.trim()
                : new Date().toLocaleDateString('es-PE', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
            content: b.content || '',
            image_url: b.image_url || '',
            likes: String(b.likes ?? '0'),
            comments: String(b.comments ?? '0'),
            link: b.link || '',
            activo: b.activo !== undefined ? (b.activo === 'true' || b.activo === true) : true,
            mostrarEnTodos: b.mostrarEnTodos !== undefined ? (b.mostrarEnTodos === 'true' || b.mostrarEnTodos === true) : false
        };

        if (req.files && req.files['imagen_file']) {
            payload.image_url = req.files['imagen_file'][0].path;
        }

        if (req.files && req.files['author_icon_file']) {
            payload.author_icon = req.files['author_icon_file'][0].path;
        }

        const nuevaPublicacion = await RedSocialPost.create(payload);
        res.status(201).json({ success: true, data: nuevaPublicacion });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al crear la publicación' });
    }
});

// @route   PUT /api/redes/:id
// @desc    Actualizar una publicación
// @access  Private (Admin/Consejo)
router.put('/:id', proteger, autorizarRoles('admin', 'consejo'), cpUpload, async (req, res) => {
    try {
        let post = await RedSocialPost.findById(req.params.id);
        if (!post) {
            return res.status(404).json({ success: false, message: 'Publicación no encontrada' });
        }

        const payload = { ...req.body };
        if (req.files && req.files['imagen_file']) {
            payload.image_url = req.files['imagen_file'][0].path;
        }
        
        if (req.files && req.files['author_icon_file']) {
            payload.author_icon = req.files['author_icon_file'][0].path;
        }
        
        if (payload.activo !== undefined) {
            payload.activo = payload.activo === 'true' || payload.activo === true;
        }
        if (payload.mostrarEnTodos !== undefined) {
            payload.mostrarEnTodos = payload.mostrarEnTodos === 'true' || payload.mostrarEnTodos === true;
        }

        const updatedPost = await RedSocialPost.findByIdAndUpdate(req.params.id, payload);

        res.json({ success: true, data: updatedPost });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al actualizar la publicación' });
    }
});

// @route   DELETE /api/redes/:id
// @desc    Eliminar una publicación
// @access  Private (Admin/Consejo)
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const post = await RedSocialPost.findById(req.params.id);
        if (!post) {
            return res.status(404).json({ success: false, message: 'Publicación no encontrada' });
        }

        await RedSocialPost.findByIdAndDelete(req.params.id);
        res.json({ success: true, data: {} });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al eliminar la publicación' });
    }
});

module.exports = router;
