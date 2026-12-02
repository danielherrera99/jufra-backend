const express = require('express');
const router = express.Router();
const QuienesSomos = require('../models/QuienesSomos');
const { proteger, autorizarRoles } = require('../middleware/auth');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const { uploadFileToDrive } = require('../utils/drive');

function hasCloudinaryConfig() {
    return Boolean(
        process.env.CLOUDINARY_CLOUD_NAME &&
        process.env.CLOUDINARY_API_KEY &&
        process.env.CLOUDINARY_API_SECRET
    );
}

if (hasCloudinaryConfig()) {
    cloudinary.config({
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
        api_key: process.env.CLOUDINARY_API_KEY,
        api_secret: process.env.CLOUDINARY_API_SECRET
    });
}

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 }
});

async function uploadMemberPhoto(file) {
    if (!file) return null;

    if (hasCloudinaryConfig()) {
        return new Promise((resolve, reject) => {
            const stream = cloudinary.uploader.upload_stream(
                {
                    folder: 'jufra_quienes_somos',
                    resource_type: 'image',
                    public_id: `miembro-${Date.now()}`
                },
                (err, result) => {
                    if (err) return reject(err);
                    resolve(result.secure_url || result.url);
                }
            );
            stream.end(file.buffer);
        });
    }

    const driveFile = await uploadFileToDrive(
        file.buffer,
        `miembro-${Date.now()}-${file.originalname || 'foto.jpg'}`,
        file.mimetype || 'image/jpeg',
        'quienes_somos'
    );
    return `https://lh3.googleusercontent.com/d/${driveFile.id}`;
}

// @route   GET /api/quienes-somos
// @desc    Obtener todos los miembros
// @access  Public
router.get('/', async (req, res) => {
    try {
        const miembros = await QuienesSomos.find().sort({ orden: 'asc' });
        res.status(200).json({
            success: true,
            data: miembros
        });
    } catch (error) {
        console.error('Error al obtener miembros:', error);
        res.status(500).json({ success: false, message: 'Error del servidor' });
    }
});

// @route   POST /api/quienes-somos
// @desc    Crear un miembro
// @access  Private (Admin, Consejo)
router.post('/', proteger, autorizarRoles('admin', 'consejo'), upload.single('foto'), async (req, res) => {
    try {
        const { nombre, rol, categoria, descripcion, orden } = req.body;
        const fotoUrl = req.file ? await uploadMemberPhoto(req.file) : null;
        const parsedOrden = orden !== undefined && orden !== '' && !Number.isNaN(parseInt(orden, 10))
            ? parseInt(orden, 10)
            : 0;

        const nuevoMiembro = await QuienesSomos.create({
            nombre,
            rol,
            categoria,
            descripcion: descripcion || '',
            fotoUrl,
            orden: parsedOrden,
            createdAt: new Date(),
            updatedAt: new Date()
        });

        res.status(201).json({
            success: true,
            data: nuevoMiembro
        });
    } catch (error) {
        console.error('Error al crear miembro:', error);
        res.status(500).json({ success: false, message: 'Error al crear miembro', error: error.message });
    }
});

// @route   PUT /api/quienes-somos/:id
// @desc    Actualizar un miembro
// @access  Private (Admin, Consejo)
router.put('/:id', proteger, autorizarRoles('admin', 'consejo'), upload.single('foto'), async (req, res) => {
    try {
        const { nombre, rol, categoria, descripcion, orden } = req.body;
        const parsedOrden = orden !== undefined && orden !== '' && !Number.isNaN(parseInt(orden, 10))
            ? parseInt(orden, 10)
            : 0;

        const updates = {
            nombre,
            rol,
            categoria,
            descripcion: descripcion || '',
            orden: parsedOrden,
            updatedAt: new Date()
        };

        if (req.file) {
            updates.fotoUrl = await uploadMemberPhoto(req.file);
        }

        const miembroActualizado = await QuienesSomos.findByIdAndUpdate(req.params.id, updates);

        if (!miembroActualizado) {
            return res.status(404).json({ success: false, message: 'Miembro no encontrado' });
        }

        const actualizado = await QuienesSomos.findById(req.params.id);

        res.status(200).json({
            success: true,
            data: actualizado
        });
    } catch (error) {
        console.error('Error al actualizar miembro:', error);
        res.status(500).json({ success: false, message: 'Error al actualizar miembro', error: error.message });
    }
});

// @route   DELETE /api/quienes-somos/:id
// @desc    Eliminar un miembro
// @access  Private (Admin, Consejo)
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const miembro = await QuienesSomos.findById(req.params.id);

        if (!miembro) {
            return res.status(404).json({ success: false, message: 'Miembro no encontrado' });
        }

        await QuienesSomos.findByIdAndDelete(req.params.id);

        res.status(200).json({
            success: true,
            message: 'Miembro eliminado correctamente'
        });
    } catch (error) {
        console.error('Error al eliminar miembro:', error);
        res.status(500).json({ success: false, message: 'Error al eliminar miembro' });
    }
});

module.exports = router;
