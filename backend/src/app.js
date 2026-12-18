const express  = require('express');
const cors     = require('cors');
const helmet   = require('helmet');

const { requireWrite }  = require('./middleware/auth');
const authRouter       = require('./routes/auth');
const productsRouter   = require('./routes/products');
const salesRouter      = require('./routes/sales');
const customersRouter  = require('./routes/customers');
const usersRouter      = require('./routes/users');
const shopsRouter      = require('./routes/shops');
const deliveriesRouter = require('./routes/deliveries');
const settingsRouter   = require('./routes/settings');
const activityRouter   = require('./routes/activity');
const commissionRouter = require('./routes/commission');
const aiRouter          = require('./routes/ai');
const updatesRouter     = require('./routes/updates');
const rolePermissionsRouter = require('./routes/rolePermissions');

const app = express();

app.set('trust proxy', 1);
app.use(helmet());

// CORS — allow frontend origin (file:// and localhost dev servers)
const allowedOrigins = [
    process.env.CLIENT_ORIGIN || 'http://localhost:5500',
    'http://127.0.0.1:5500',
    'http://localhost:3000',
    'null', // file:// requests have Origin: null
    'https://achieverbangs.github.io',
];

app.use(cors({
    origin: (origin, cb) => {
        if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
        cb(new Error(`CORS blocked: ${origin}`));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
}));

app.use(express.json());

// Health check
app.get('/api/health', (req, res) => res.json({
    status: 'ok', app: 'Reliavolt Supply API',
    revision: process.env.RAILWAY_GIT_COMMIT_SHA || null,
    features: ['expenditures', 'deposits', 'pre-inventory'],
}));

// Routes
app.use('/api/auth', authRouter); // mounted first, so a login/password request never hits requireWrite below

// Global write gate — a user with can_write off can still reach every GET route past
// this point, just not any create/edit/delete. See requireWrite in middleware/auth.js.
app.use(requireWrite);

app.use('/api/products',   productsRouter);
app.use('/api/sales',      salesRouter);
app.use('/api/customers',  customersRouter);
app.use('/api/users',      usersRouter);
app.use('/api/shops',      shopsRouter);
app.use('/api/pre-inventory', require('./routes/preInventory'));
app.use('/api/deposits', require('./routes/deposits'));
app.use('/api/expenditures', require('./routes/expenditures'));
app.use('/api/deliveries', deliveriesRouter);
app.use('/api/settings',   settingsRouter);
app.use('/api/activity',   activityRouter);
app.use('/api/worker-loans', require('./routes/workerLoans'));
app.use('/api/commission', commissionRouter);
app.use('/api/ai',         aiRouter);
app.use('/api/updates',    updatesRouter);
app.use('/api/role-permissions', rolePermissionsRouter);

// 404 handler
app.use((req, res) => res.status(404).json({ error: `Route ${req.method} ${req.path} not found` }));

// Global error handler
app.use((err, req, res, next) => {
    console.error(err.stack);
    if (err.message && err.message.startsWith('CORS blocked')) {
        return res.status(403).json({ error: 'Origin not allowed' });
    }
    res.status(500).json({ error: 'Internal server error' });
});

module.exports = app;
