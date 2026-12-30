const express = require('express');
const router = express.Router();
const WebConfig = require('../models/WebConfig');
const HeroSlide = require('../models/HeroSlide');
const db = require('../db');
const QRCode = require('qrcode');
const { proteger, autorizarRoles } = require('../middleware/auth');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const { CloudinaryStorage } = require('multer-storage-cloudinary');

// Reutilizar configuración Cloudinary
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

const storage = new CloudinaryStorage({
  cloudinary: cloudinary,
  params: {
    folder: 'jufra_web',
    allowed_formats: ['jpg', 'png', 'jpeg', 'webp'],
    public_id: (req, file) => `web-media-${Date.now()}`,
  },
});

const upload = multer({
    storage: storage,
    limits: { fileSize: 8 * 1024 * 1024 }, // 8MB
    fileFilter: (req, file, cb) => {
        if (file.mimetype.startsWith('image/')) {
            cb(null, true);
        } else {
            cb(new Error('Solo se permiten imágenes'), false);
        }
    }
});

function parseBooleanInput(val, fallback = true) {
    if (val === undefined || val === null || val === '') return fallback;
    if (typeof val === 'boolean') return val;
    return val === 'true' || val === '1' || val === 1;
}

const GITHUB_RELEASES_LATEST_URL = 'https://github.com/danielherrera99/jufra-mobile/releases/latest';
const GITHUB_APK_DIRECT_URL = 'https://github.com/danielherrera99/jufra-mobile/releases/latest/download/Jufra-Pomalca.apk';
const RELEASE_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedGithubRelease = { version: null, checkedAt: 0 };
let cachedApkMeta = { url: null, sizeMb: null, qrDataUrl: null, checkedAt: 0 };

function parseSemver(raw) {
    const cleaned = String(raw || '').trim().replace(/^[vV]/, '').split(/[-+]/)[0];
    if (!/^\d+(\.\d+){0,2}$/.test(cleaned)) return null;
    const parts = cleaned.split('.').map((n) => Number.parseInt(n, 10));
    while (parts.length < 3) parts.push(0);
    return parts;
}

function isVersionNewer(candidate, current) {
    const a = parseSemver(candidate);
    const b = parseSemver(current);
    if (!a) return false;
    if (!b) return true;
    for (let i = 0; i < 3; i += 1) {
        if (a[i] > b[i]) return true;
        if (a[i] < b[i]) return false;
    }
    return false;
}

async function getLatestGithubAppVersion() {
    const now = Date.now();
    if (now - cachedGithubRelease.checkedAt < RELEASE_CACHE_TTL_MS) {
        return cachedGithubRelease.version;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);

    try {
        const resp = await fetch(GITHUB_RELEASES_LATEST_URL, {
            method: 'HEAD',
            redirect: 'manual',
            signal: controller.signal
        });
        clearTimeout(timeoutId);

        const location = resp.headers.get('location') || '';
        const match = location.match(/\/releases\/tag\/(v?\d+\.\d+\.\d+)/i);
        if (match && match[1]) {
            const normalized = `v${match[1].replace(/^[vV]/, '')}`;
            cachedGithubRelease = { version: normalized, checkedAt: now };
            return normalized;
        }
        cachedGithubRelease = { version: cachedGithubRelease.version, checkedAt: now };
        return cachedGithubRelease.version;
    } catch {
        clearTimeout(timeoutId);
        return cachedGithubRelease.version;
    }
}

async function getApkDownloadMeta(apkUrl) {
    const cleanUrl = String(apkUrl || '').trim();
    if (!cleanUrl) return { sizeMb: null, qrDataUrl: null };

    const now = Date.now();
    if (
        cachedApkMeta.url === cleanUrl &&
        now - cachedApkMeta.checkedAt < RELEASE_CACHE_TTL_MS &&
        cachedApkMeta.qrDataUrl
    ) {
        return { sizeMb: cachedApkMeta.sizeMb, qrDataUrl: cachedApkMeta.qrDataUrl };
    }

    let qrDataUrl = cachedApkMeta.url === cleanUrl ? cachedApkMeta.qrDataUrl : null;
    if (!qrDataUrl) {
        try {
            qrDataUrl = await QRCode.toDataURL(cleanUrl, {
                width: 220,
                margin: 1,
                color: { dark: '#1C120C', light: '#FFFFFF' }
            });
        } catch {
            qrDataUrl = null;
        }
    }

    let sizeMb = cachedApkMeta.url === cleanUrl ? cachedApkMeta.sizeMb : null;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);
    try {
        const resp = await fetch(cleanUrl, {
            method: 'HEAD',
            redirect: 'follow',
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        const len = Number(resp.headers.get('content-length'));
        if (Number.isFinite(len) && len > 0) {
            sizeMb = Math.round(len / (1024 * 1024));
        }
    } catch {
        clearTimeout(timeoutId);
    }

    cachedApkMeta = { url: cleanUrl, sizeMb, qrDataUrl, checkedAt: now };
    return { sizeMb, qrDataUrl };
}

// @route   GET /api/web-config
// @desc    Obtener configuración pública de la web y slides activos del carrusel
// @access  Public
router.get('/', async (req, res) => {
    try {
        let config = await WebConfig.findOne();
        if (!config) {
            config = await WebConfig.create({});
        }

        const currentUrl = String(config.appApkUrl || '').trim();
        const usesGithubReleases =
            !currentUrl || currentUrl.includes('github.com/danielherrera99/jufra-mobile/releases');

        if (usesGithubReleases) {
            const latestGithubVersion = await getLatestGithubAppVersion();
            if (latestGithubVersion && isVersionNewer(latestGithubVersion, config.appVersion)) {
                config.appVersion = latestGithubVersion;
                if (!currentUrl) {
                    config.appApkUrl = GITHUB_APK_DIRECT_URL;
                }
                config.updatedAt = new Date();
                config.save().catch((err) => {
                    console.warn('No se pudo persistir appVersion desde GitHub:', err.message);
                });
            }
        }

        const effectiveApkUrl = String(config.appApkUrl || '').trim() || GITHUB_APK_DIRECT_URL;
        const { sizeMb: appSizeMb, qrDataUrl: appApkQr } = await getApkDownloadMeta(effectiveApkUrl);

        const slideRows = await db('hero_slides')
            .where('activo', true)
            .orderBy('orden', 'asc')
            .orderBy('created_at', 'asc');
        const heroSlides = slideRows.map(r => HeroSlide.fromPostgres(r));
        res.json({ success: true, data: config, heroSlides, appApkQr, appSizeMb });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// @route   PUT /api/web-config
// @desc    Actualizar configuración de la web
// @access  Private (Admin)
router.put('/', proteger, autorizarRoles('admin'), upload.single('promoFile'), async (req, res) => {
    try {
        let updateData = { ...req.body };
        
        if (req.file) {
            updateData.promoImagenUrl = req.file.path;
        }

        if (updateData.promoActiva === 'true') updateData.promoActiva = true;
        if (updateData.promoActiva === 'false') updateData.promoActiva = false;

        let config = await WebConfig.findOne();
        if (!config) {
            config = await WebConfig.create(updateData);
        } else {
            Object.assign(config, updateData);
            config.updatedAt = new Date();
            await config.save();
        }
        res.json({ success: true, message: 'Configuración actualizada correctamente', data: config });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

async function getApkDownloadMeta(apkUrl) {
    const cleanUrl = String(apkUrl || '').trim();
    if (!cleanUrl) return { sizeMb: null, qrDataUrl: null };

    const now = Date.now();
    if (
        cachedApkMeta.url === cleanUrl &&
        now - cachedApkMeta.checkedAt < RELEASE_CACHE_TTL_MS &&
        cachedApkMeta.qrDataUrl
    ) {
        return { sizeMb: cachedApkMeta.sizeMb, qrDataUrl: cachedApkMeta.qrDataUrl };
    }

    let qrDataUrl = cachedApkMeta.url === cleanUrl ? cachedApkMeta.qrDataUrl : null;
    if (!qrDataUrl) {
        try {
            qrDataUrl = await QRCode.toDataURL(cleanUrl, {
                width: 220,
                margin: 1,
                color: { dark: '#1C120C', light: '#FFFFFF' }
            });
        } catch {
            qrDataUrl = null;
        }
    }

    let sizeMb = cachedApkMeta.url === cleanUrl ? cachedApkMeta.sizeMb : null;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);
    try {
        const resp = await fetch(cleanUrl, {
            method: 'HEAD',
            redirect: 'follow',
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        const len = Number(resp.headers.get('content-length'));
        if (Number.isFinite(len) && len > 0) {
            sizeMb = Math.round(len / (1024 * 1024));
        }
    } catch {
        clearTimeout(timeoutId);
    }

    cachedApkMeta = { url: cleanUrl, sizeMb, qrDataUrl, checkedAt: now };
    return { sizeMb, qrDataUrl };
}

// @route   GET /api/web-config/hero-slides
// @desc    Obtener slides activos del carrusel principal
// @access  Public
router.get('/hero-slides', async (req, res) => {
    try {
        const rows = await db('hero_slides')
            .where('activo', true)
            .orderBy('orden', 'asc')
            .orderBy('created_at', 'asc');
        res.json({ success: true, slides: rows.map(r => HeroSlide.fromPostgres(r)) });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

async function getApkDownloadMeta(apkUrl) {
    const cleanUrl = String(apkUrl || '').trim();
    if (!cleanUrl) return { sizeMb: null, qrDataUrl: null };

    const now = Date.now();
    if (
        cachedApkMeta.url === cleanUrl &&
        now - cachedApkMeta.checkedAt < RELEASE_CACHE_TTL_MS &&
        cachedApkMeta.qrDataUrl
    ) {
        return { sizeMb: cachedApkMeta.sizeMb, qrDataUrl: cachedApkMeta.qrDataUrl };
    }

    let qrDataUrl = cachedApkMeta.url === cleanUrl ? cachedApkMeta.qrDataUrl : null;
    if (!qrDataUrl) {
        try {
            qrDataUrl = await QRCode.toDataURL(cleanUrl, {
                width: 220,
                margin: 1,
                color: { dark: '#1C120C', light: '#FFFFFF' }
            });
        } catch {
            qrDataUrl = null;
        }
    }

    let sizeMb = cachedApkMeta.url === cleanUrl ? cachedApkMeta.sizeMb : null;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);
    try {
        const resp = await fetch(cleanUrl, {
            method: 'HEAD',
            redirect: 'follow',
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        const len = Number(resp.headers.get('content-length'));
        if (Number.isFinite(len) && len > 0) {
            sizeMb = Math.round(len / (1024 * 1024));
        }
    } catch {
        clearTimeout(timeoutId);
    }

    cachedApkMeta = { url: cleanUrl, sizeMb, qrDataUrl, checkedAt: now };
    return { sizeMb, qrDataUrl };
}

// @route   GET /api/web-config/hero-slides/admin
// @desc    Obtener todos los slides (activos e inactivos) para el panel admin
// @access  Private (Admin)
router.get('/hero-slides/admin', proteger, autorizarRoles('admin'), async (req, res) => {
    try {
        const rows = await db('hero_slides')
            .orderBy('orden', 'asc')
            .orderBy('created_at', 'asc');
        res.json({ success: true, slides: rows.map(r => HeroSlide.fromPostgres(r)) });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// @route   POST /api/web-config/hero-slides
// @desc    Crear un slide para el carrusel de portada
// @access  Private (Admin)
router.post('/hero-slides', proteger, autorizarRoles('admin'), upload.single('imageFile'), async (req, res) => {
    try {
        const b = req.body;
        const imageUrl = req.file ? req.file.path : (b.imageUrl || '').trim();

        if (!b.title || !b.title.trim()) {
            return res.status(400).json({ success: false, message: 'El título del slide es obligatorio.' });
        }
        if (!imageUrl) {
            return res.status(400).json({ success: false, message: 'Debes subir una imagen o indicar una URL válida.' });
        }

        const slide = await HeroSlide.create({
            orden: Number.isFinite(Number(b.orden)) ? parseInt(b.orden, 10) : 0,
            activo: parseBooleanInput(b.activo, true),
            brandKicker: b.brandKicker || '',
            title: b.title.trim(),
            statusHighlight: b.statusHighlight || '',
            description: b.description || '',
            primaryLabel: b.primaryLabel || 'Únete a la fraternidad',
            primaryAction: b.primaryAction || 'modal-unete',
            secondaryNote: b.secondaryNote || '',
            footerNote: b.footerNote || 'Domingos 5:00 PM · Pomalca',
            infoTarget: b.infoTarget || '#mision',
            modalCategoria: b.modalCategoria || 'Encuentros',
            modalSubtitulo: b.modalSubtitulo || '',
            modalTitulo: b.modalTitulo || '',
            modalDescripcion: b.modalDescripcion || '',
            modalFecha: b.modalFecha || '',
            modalHorario: b.modalHorario || '',
            modalLugar: b.modalLugar || '',
            modalResponsable: b.modalResponsable || '',
            modalCtaLabel: b.modalCtaLabel || 'Confirmar asistencia',
            imageUrl,
            imageAlt: b.imageAlt || b.title.trim()
        });

        res.status(201).json({ success: true, slide });
    } catch (error) {
        console.error('Error al crear hero slide:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// @route   PUT /api/web-config/hero-slides/:id
// @desc    Actualizar un slide del carrusel de portada
// @access  Private (Admin)
router.put('/hero-slides/:id', proteger, autorizarRoles('admin'), upload.single('imageFile'), async (req, res) => {
    try {
        const existing = await HeroSlide.findById(req.params.id);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Slide no encontrado.' });
        }

        const b = req.body;
        const nextImageUrl = req.file ? req.file.path : (b.imageUrl !== undefined ? b.imageUrl.trim() : existing.imageUrl);

        const slide = await HeroSlide.findByIdAndUpdate(req.params.id, {
            orden: b.orden !== undefined && b.orden !== '' ? parseInt(b.orden, 10) : existing.orden,
            activo: b.activo !== undefined ? parseBooleanInput(b.activo, existing.activo) : existing.activo,
            brandKicker: b.brandKicker !== undefined ? b.brandKicker : existing.brandKicker,
            title: b.title !== undefined && b.title.trim() ? b.title.trim() : existing.title,
            statusHighlight: b.statusHighlight !== undefined ? b.statusHighlight : existing.statusHighlight,
            description: b.description !== undefined ? b.description : existing.description,
            primaryLabel: b.primaryLabel !== undefined ? b.primaryLabel : existing.primaryLabel,
            primaryAction: b.primaryAction !== undefined ? b.primaryAction : existing.primaryAction,
            secondaryNote: b.secondaryNote !== undefined ? b.secondaryNote : existing.secondaryNote,
            footerNote: b.footerNote !== undefined ? b.footerNote : existing.footerNote,
            infoTarget: b.infoTarget !== undefined ? b.infoTarget : existing.infoTarget,
            modalCategoria: b.modalCategoria !== undefined ? b.modalCategoria : existing.modalCategoria,
            modalSubtitulo: b.modalSubtitulo !== undefined ? b.modalSubtitulo : existing.modalSubtitulo,
            modalTitulo: b.modalTitulo !== undefined ? b.modalTitulo : existing.modalTitulo,
            modalDescripcion: b.modalDescripcion !== undefined ? b.modalDescripcion : existing.modalDescripcion,
            modalFecha: b.modalFecha !== undefined ? b.modalFecha : existing.modalFecha,
            modalHorario: b.modalHorario !== undefined ? b.modalHorario : existing.modalHorario,
            modalLugar: b.modalLugar !== undefined ? b.modalLugar : existing.modalLugar,
            modalResponsable: b.modalResponsable !== undefined ? b.modalResponsable : existing.modalResponsable,
            modalCtaLabel: b.modalCtaLabel !== undefined ? b.modalCtaLabel : existing.modalCtaLabel,
            imageUrl: nextImageUrl || existing.imageUrl,
            imageAlt: b.imageAlt !== undefined ? b.imageAlt : existing.imageAlt,
            updatedAt: new Date()
        });

        res.json({ success: true, slide });
    } catch (error) {
        console.error('Error al actualizar hero slide:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// @route   PATCH /api/web-config/hero-slides/:id/toggle
// @desc    Activar o desactivar rápidamente un slide
// @access  Private (Admin)
router.patch('/hero-slides/:id/toggle', proteger, autorizarRoles('admin'), async (req, res) => {
    try {
        const existing = await HeroSlide.findById(req.params.id);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Slide no encontrado.' });
        }
        const nextActivo = req.body.activo !== undefined ? parseBooleanInput(req.body.activo, !existing.activo) : !existing.activo;
        const slide = await HeroSlide.findByIdAndUpdate(req.params.id, {
            activo: nextActivo,
            updatedAt: new Date()
        });
        res.json({ success: true, slide });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// @route   DELETE /api/web-config/hero-slides/:id
// @desc    Eliminar un slide del carrusel
// @access  Private (Admin)
router.delete('/hero-slides/:id', proteger, autorizarRoles('admin'), async (req, res) => {
    try {
        const existing = await HeroSlide.findById(req.params.id);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Slide no encontrado.' });
        }
        await HeroSlide.findByIdAndDelete(req.params.id);
        res.json({ success: true, message: 'Slide eliminado correctamente.' });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

module.exports = router;
