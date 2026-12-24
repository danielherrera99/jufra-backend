const express = require('express');
const router = express.Router();
const registroMascotaController = require('../controllers/registroMascotaController');
const { proteger, autorizarRoles } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/security');

const mascotasPublicCreateLimiter = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 12,
    keyPrefix: 'mascotas-public-create',
    message: 'Demasiados registros de mascotas desde esta red. Intenta más tarde.'
});

const mascotasPublicQueryLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 25,
    keyPrefix: 'mascotas-public-query',
    message: 'Demasiadas consultas seguidas. Intenta en unos minutos.'
});

// Rutas públicas
router.post('/registro', mascotasPublicCreateLimiter, registroMascotaController.crearRegistro);
router.get('/estado/:idSolicitud', mascotasPublicQueryLimiter, registroMascotaController.consultarEstado);
router.get('/descargar-certificado/:idSolicitud', mascotasPublicQueryLimiter, registroMascotaController.generarCertificadoPDF);

// Rutas privadas (Admin Dashboard)
router.get('/', proteger, autorizarRoles('admin', 'editor', 'consejo'), registroMascotaController.obtenerRegistros);
router.post('/', proteger, autorizarRoles('admin', 'editor', 'consejo'), registroMascotaController.crearRegistroAdmin);
router.put('/:id/servicios', proteger, autorizarRoles('admin', 'editor', 'consejo'), registroMascotaController.actualizarServicios);
router.put('/:id/aprobar', proteger, autorizarRoles('admin', 'editor', 'consejo'), registroMascotaController.aprobarRegistro);
router.delete('/:id', proteger, autorizarRoles('admin', 'editor', 'consejo'), registroMascotaController.eliminarRegistro);

module.exports = router;
