const express = require('express');
const router = express.Router();
const Fraternidad = require('../models/Fraternidad');
const { proteger, autorizarRoles } = require('../middleware/auth');

// @route   GET /api/fraternidades
// @desc    Obtener todas las fraternidades (Público)
// @access  Public
router.get('/', async (req, res) => {
    try {
        const fraternidades = await Fraternidad.find().sort({ departamento: 1, nombre: 1 });
        res.json({ success: true, count: fraternidades.length, data: fraternidades });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al obtener las fraternidades' });
    }
});

// @route   GET /api/fraternidades/:id
// @desc    Obtener una fraternidad por ID
// @access  Public
router.get('/:id', async (req, res) => {
    try {
        const fraternidad = await Fraternidad.findById(req.params.id);
        if (!fraternidad) {
            return res.status(404).json({ success: false, message: 'Fraternidad no encontrada' });
        }
        res.json({ success: true, data: fraternidad });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al obtener la fraternidad' });
    }
});

// @route   POST /api/fraternidades
// @desc    Crear una nueva fraternidad (SuperAdmin / Admin Nacional)
// @access  Private
router.post('/', proteger, autorizarRoles('superadmin', 'admin_nacional'), async (req, res) => {
    try {
        const { nombre, departamento, parroquia, zona, contacto, telefono, enlaceSocial, latitud, longitud } = req.body;
        
        if (!nombre || !departamento || !zona) {
            return res.status(400).json({ success: false, message: 'Nombre, departamento y zona son obligatorios' });
        }

        const parsedLat = latitud !== undefined && latitud !== null && latitud !== '' ? parseFloat(latitud) : null;
        const parsedLng = longitud !== undefined && longitud !== null && longitud !== '' ? parseFloat(longitud) : null;

        const nuevaFraternidad = await Fraternidad.create({
            nombre,
            departamento,
            parroquia,
            zona,
            contacto,
            telefono,
            enlaceSocial,
            ...(Number.isFinite(parsedLat) ? { latitud: parsedLat } : {}),
            ...(Number.isFinite(parsedLng) ? { longitud: parsedLng } : {})
        });

        res.status(201).json({ success: true, data: nuevaFraternidad });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al crear la fraternidad' });
    }
});

// @route   PUT /api/fraternidades/:id
// @desc    Actualizar una fraternidad (Admin/Consejo o Coordinador de esa Fraternidad)
// @access  Private
router.put('/:id', proteger, async (req, res) => {
    try {
        const actor = req.usuario || req.user;
        const userRole = (actor?.rol || '').toLowerCase();
        const userCargo = (actor?.cargo || '').toLowerCase();
        const userFraternidad = actor?.fraternidad_id || actor?.fraternidadId;
        const isNationalAdmin = ['superadmin', 'admin_nacional'].includes(userRole);
        const isLocalAdminOrConsejo = ['admin', 'consejo'].includes(userRole) ||
            ['coordinador', 'vice-coordinador', 'secretario', 'tesorero', 'formador'].includes(userCargo);
        const isOwnFraternidad = Boolean(userFraternidad && String(userFraternidad) === String(req.params.id));

        if (!isNationalAdmin && !(isLocalAdminOrConsejo && isOwnFraternidad)) {
            return res.status(403).json({ success: false, message: 'No tienes permisos para modificar los datos de esta fraternidad.' });
        }

        const { 
            nombre, departamento, parroquia, zona, contacto, telefono, enlaceSocial,
            descripcion, lema, direccion, horarioReunion, instagram, facebook, tiktok,
            bannerUrl, logoUrl, latitud, longitud
        } = req.body;
        
        let fraternidad = await Fraternidad.findById(req.params.id);
        if (!fraternidad) {
            return res.status(404).json({ success: false, message: 'Fraternidad no encontrada' });
        }

        // Solo Admin Nacional / SuperAdmin puede cambiar nombre, departamento o zona
        if (nombre && isNationalAdmin) fraternidad.nombre = nombre;
        if (departamento && isNationalAdmin) fraternidad.departamento = departamento;
        if (zona && isNationalAdmin) fraternidad.zona = zona;

        // Coordinador local o admin pueden actualizar información y portal web
        if (parroquia !== undefined) fraternidad.parroquia = parroquia;
        if (contacto !== undefined) fraternidad.contacto = contacto;
        if (telefono !== undefined) fraternidad.telefono = telefono;
        if (enlaceSocial !== undefined) fraternidad.enlaceSocial = enlaceSocial;
        if (descripcion !== undefined) fraternidad.descripcion = descripcion;
        if (lema !== undefined) fraternidad.lema = lema;
        if (direccion !== undefined) fraternidad.direccion = direccion;
        if (horarioReunion !== undefined) fraternidad.horarioReunion = horarioReunion;
        if (instagram !== undefined) fraternidad.instagram = instagram;
        if (facebook !== undefined) fraternidad.facebook = facebook;
        if (tiktok !== undefined) fraternidad.tiktok = tiktok;
        if (bannerUrl !== undefined) fraternidad.bannerUrl = bannerUrl;
        if (logoUrl !== undefined) fraternidad.logoUrl = logoUrl;
        if (latitud !== undefined) {
            fraternidad.latitud = latitud === null || latitud === '' ? null : parseFloat(latitud);
        }
        if (longitud !== undefined) {
            fraternidad.longitud = longitud === null || longitud === '' ? null : parseFloat(longitud);
        }

        await fraternidad.save();
        res.json({ success: true, data: fraternidad, message: '¡Datos de la fraternidad actualizados con éxito!' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al actualizar la fraternidad' });
    }
});

// @route   DELETE /api/fraternidades/:id
// @desc    Eliminar una fraternidad (SuperAdmin / Admin Nacional)
// @access  Private
router.delete('/:id', proteger, autorizarRoles('superadmin', 'admin_nacional'), async (req, res) => {
    try {
        const fraternidad = await Fraternidad.findById(req.params.id);
        if (!fraternidad) {
            return res.status(404).json({ success: false, message: 'Fraternidad no encontrada' });
        }

        await fraternidad.deleteOne();
        res.json({ success: true, message: 'Fraternidad eliminada con éxito' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al eliminar la fraternidad' });
    }
});

module.exports = router;
