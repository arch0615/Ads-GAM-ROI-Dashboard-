// PM2 process definitions for the ROI dashboard.
//
// One HTTP process today. As the sync workers (Google Ads / GAM) land
// in later commits we'll split them into their own PM2 apps here so a
// heavy sync run cannot stall the HTTP layer — same pattern that saved
// us on the push-automation project.

module.exports = {
  apps: [
    {
      name: 'roi-api',
      cwd: './backend',
      script: 'index.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_restarts: 10,
      min_uptime: 10_000,
      max_memory_restart: '500M',
      watch: false,
      env: {
        NODE_ENV: 'production',
        PORT: '4000',
      },
      error_file: './logs/api-error.log',
      out_file: './logs/api-out.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
    },
  ],
};
