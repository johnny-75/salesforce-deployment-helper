import { defineConfig } from 'vitepress';

// Served at https://staging.felizen.com/docs/ (see deploy/Caddyfile), so every URL is under /docs/.
export default defineConfig({
  title: 'SFDH Docs',
  description: 'Salesforce Prod Deployment Helper: developer and API documentation',
  base: '/docs/',
  srcDir: 'pages',
  outDir: 'dist',
  cleanUrls: true,
  lastUpdated: false,
  // Local URLs in the setup guide aren't reachable at build time; every other dead link fails the build.
  ignoreDeadLinks: 'localhostLinks',
  themeConfig: {
    search: { provider: 'local' },
    nav: [
      { text: 'Guide', link: '/guide/overview' },
      { text: 'Modules', link: '/modules/' },
      { text: 'API reference', link: '/api/' },
      { text: 'Operations', link: '/operations/deployment-runbook' },
      { text: 'Release notes', link: '/release-notes' },
    ],
    sidebar: [
      {
        text: 'Guide',
        items: [
          { text: 'Overview', link: '/guide/overview' },
          { text: 'Local setup', link: '/guide/local-setup' },
          { text: 'Documenting a feature', link: '/guide/writing-docs' },
          { text: 'Code patterns', link: '/guide/code-patterns' },
        ],
      },
      {
        text: 'Modules: Platform',
        items: [
          { text: 'All modules', link: '/modules/' },
          { text: 'Monorepo and CI', link: '/modules/monorepo-ci' },
          { text: 'Staging infrastructure', link: '/modules/staging-infrastructure' },
          { text: 'Email', link: '/modules/email' },
        ],
      },
      {
        text: 'Modules: Tenancy and access',
        items: [
          { text: 'Database and tenancy', link: '/modules/database' },
          { text: 'Authentication and RBAC', link: '/modules/auth-rbac' },
          { text: 'Sign-in, MFA and SSO', link: '/modules/sign-in' },
          { text: 'Users', link: '/modules/users' },
          { text: 'Audit log', link: '/modules/audit-log' },
          { text: 'Operator console', link: '/modules/operator-console' },
        ],
      },
      {
        text: 'Modules: Connections',
        items: [
          { text: 'Token vault', link: '/modules/token-vault' },
          { text: 'Salesforce org connections', link: '/modules/salesforce-orgs' },
          { text: 'GitHub repository connections', link: '/modules/github-repositories' },
          { text: 'Projects', link: '/modules/projects' },
        ],
      },
      {
        text: 'Modules: Drift detection',
        items: [
          { text: 'Releases and the release manifest', link: '/modules/releases' },
          { text: 'Retrieving production metadata', link: '/modules/production-retrieval' },
        ],
      },
      {
        text: 'API reference',
        items: [
          { text: 'Conventions', link: '/api/' },
          { text: 'Errors', link: '/api/errors' },
          { text: 'Sign-in endpoints', link: '/api/auth' },
          { text: 'GET /v1/me', link: '/api/me' },
          { text: 'Users endpoints', link: '/api/users' },
          { text: 'SSO connections', link: '/api/sso-connections' },
          { text: 'Org connections', link: '/api/org-connections' },
          { text: 'Repository connections', link: '/api/git-connections' },
          { text: 'Projects', link: '/api/projects' },
          { text: 'Releases', link: '/api/releases' },
          { text: 'Audit log', link: '/api/audit-events' },
          { text: 'Operator console', link: '/api/operator' },
        ],
      },
      {
        text: 'Reference',
        items: [
          { text: 'Environment variables', link: '/reference/environment' },
          { text: 'Roles and permissions', link: '/reference/rbac' },
        ],
      },
      {
        text: 'Operations',
        items: [{ text: 'Deployment runbook', link: '/operations/deployment-runbook' }],
      },
      { text: 'Release notes', link: '/release-notes' },
    ],
    outline: { level: [2, 3] },
    footer: { message: 'Updated as each feature ships.' },
  },
});
