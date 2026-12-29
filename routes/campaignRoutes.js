const express = require('express');
const router = express.Router();
const campaignController = require('../controllers/campaignController');
const { proteger, autorizarRoles } = require('../middleware/auth');

// Rutas base: /api/campaigns
router.get('/active', campaignController.getActiveCampaign);
router.get('/', proteger, autorizarRoles('admin', 'consejo'), campaignController.getCampaigns);
router.post('/', proteger, autorizarRoles('admin', 'consejo'), campaignController.createCampaign);
router.put('/:id', proteger, autorizarRoles('admin', 'consejo'), campaignController.updateCampaign);
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo'), campaignController.deleteCampaign);

module.exports = router;
