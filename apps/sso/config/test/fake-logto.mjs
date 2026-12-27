// A small in-memory stand-in for the parts of Logto's Management API that
// sync.mjs uses, shaped like Logto 1.47's answers. Made-up data only. The
// end-to-end tests (apps/sso/tests/test_sso.py) run the script against the
// real Logto image as well.

export const APP_ID = 'cfgapp0000000000000001';
export const APP_SECRET = 'fake-secret-0123456789abcdefghij';
export const TOKEN = 'fake-token-zyxwvutsrqponmlkjihg';
/** Start of the fake webhook signing keys: must never be printed. */
export const HOOK_KEY = 'fake-hook-signing-key-';

const KNOWN_LANGUAGES = ['en', 'id-ID', 'de', 'fr', 'pl-PL'];
const KNOWN_TEXTS = { description: ['enter_passcode', 'email', 'phone_number'], action: ['enter_passcode', 'sign_in'] };

let counter = 0;
const id = (prefix) => `${prefix}${String((counter += 1)).padStart(6, '0')}`;

export class FakeLogto {
  constructor() {
    this.calls = [];
    this.tokenFailures = 0; // answer 503 this many times first
    this.failOn = undefined; // "METHOD /path" prefix to answer 500
    this.apps = [
      { id: APP_ID, name: 'ppi-config-ci', type: 'MachineToMachine', description: null, secret: 'internal-secret-xyz', oidcClientMetadata: { redirectUris: [], postLogoutRedirectUris: [] }, customClientMetadata: {} },
    ];
    this.resources = [
      { id: 'mgmt', name: 'Logto Management API', indicator: 'https://default.logto.app/api', accessTokenTtl: 3600, scopes: [{ id: 'all', name: 'all', description: 'Default scope', resourceId: 'mgmt' }] },
    ];
    this.roles = [{ id: 'm2mrole', name: 'Logto Management API access', description: 'm2m', type: 'MachineToMachine', isDefault: false }];
    this.roleScopes = new Map([['m2mrole', ['all']]]);
    this.sie = {
      signInMode: 'SignIn',
      privacyPolicyUrl: 'https://sso.example.test/ppi/privacy',
      termsOfUseUrl: null,
      branding: { logoUrl: 'https://logto.io/logo.svg' },
      color: { primaryColor: '#6139F6', isDarkModeEnabled: false, darkPrimaryColor: '#8768F8' },
      languageInfo: { autoDetect: true, fallbackLanguage: 'en' },
    };
    // As Logto seeds the default tenant: Account API off, no fields.
    this.accountCenter = {
      tenantId: 'default', id: 'default', enabled: false, fields: {}, webauthnRelatedOrigins: [],
      deleteAccountUrl: null, customCss: null, profileFields: null, maximumAuthenticationAgeInSeconds: 600,
    };
    // Sign-in page texts per language, as Logto stores them.
    this.customPhrases = [];
    // Email templates (Logto 1.47 email_templates), one per language and type.
    this.emailTemplates = [];
    this.hooks = [];
    this.fetch = this.fetch.bind(this);
  }

  scope(scopeId) {
    for (const r of this.resources) {
      const s = r.scopes.find((x) => x.id === scopeId);
      if (s) return s;
    }
    return undefined;
  }

  addApp(app) {
    const full = { id: id('app'), description: null, secret: 'internal-secret', customClientMetadata: {}, ...app };
    this.apps.push(full);
    return full;
  }

  addResource(name, indicator, scopeNames = []) {
    const r = { id: id('res'), name, indicator, accessTokenTtl: 3600, scopes: [] };
    for (const n of scopeNames) r.scopes.push({ id: id('scp'), name: n, description: `about ${n}`, resourceId: r.id });
    this.resources.push(r);
    return r;
  }

  addRole(name, scopeIds = [], extra = {}) {
    const r = { id: id('rol'), name, description: `the ${name} role`, type: 'User', isDefault: false, ...extra };
    this.roles.push(r);
    this.roleScopes.set(r.id, [...scopeIds]);
    return r;
  }

  async fetch(url, init = {}) {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    const path = u.pathname;
    this.calls.push(`${method} ${path}${u.search}`);
    const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const auth = new Headers(init.headers).get('authorization') ?? '';

    if (path === '/oidc/token') {
      if (this.tokenFailures > 0) {
        this.tokenFailures -= 1;
        return json(503, { error: 'unavailable' });
      }
      const expected = `Basic ${Buffer.from(`${APP_ID}:${APP_SECRET}`).toString('base64')}`;
      const form = new URLSearchParams(String(init.body));
      if (auth !== expected) return json(401, { error: 'invalid_client', error_description: `client secret ${APP_SECRET} wrong` });
      if (form.get('resource') !== 'https://default.logto.app/api' || form.get('scope') !== 'all') return json(400, { error: 'invalid_target' });
      return json(200, { access_token: TOKEN, token_type: 'Bearer', expires_in: 3600, scope: 'all' });
    }
    if (!path.startsWith('/api/')) return json(404, {});
    if (auth !== `Bearer ${TOKEN}`) return json(401, { code: 'auth.unauthorized' });
    if (this.failOn && `${method} ${path}`.startsWith(this.failOn)) {
      return json(500, { code: 'unexpected', message: `boom with ${APP_SECRET} and ${TOKEN}`, data: { email: 'member@example.com' } });
    }
    const body = init.body ? JSON.parse(init.body) : undefined;
    const p = path.slice(4).split('/').filter(Boolean); // ['applications', id, ...]

    // Applications
    if (p[0] === 'applications') {
      if (p.length === 1 && method === 'GET') return json(200, this.apps);
      if (p.length === 1 && method === 'POST') {
        const app = this.addApp({ name: body.name, type: body.type, description: body.description ?? null, oidcClientMetadata: body.oidcClientMetadata, customClientMetadata: body.customClientMetadata ?? {}, secret: 'new-app-secret-should-never-print' });
        return json(200, app);
      }
      const app = this.apps.find((a) => a.id === p[1]);
      if (!app) return json(404, { code: 'entity.not_exists' });
      if (method === 'PATCH') {
        Object.assign(app, body); // Logto replaces each given field whole
        return json(200, app);
      }
      if (method === 'DELETE') {
        this.apps = this.apps.filter((a) => a !== app);
        return json(204);
      }
    }

    // API resources and their scopes
    if (p[0] === 'resources') {
      if (p.length === 1 && method === 'GET') return json(200, u.searchParams.get('includeScopes') === 'true' ? this.resources : this.resources.map(({ scopes, ...r }) => r));
      if (p.length === 1 && method === 'POST') {
        if (this.resources.some((r) => r.indicator === body.indicator)) return json(422, { code: 'resource.indicator_exists' });
        const r = this.addResource(body.name, body.indicator);
        if (body.accessTokenTtl) r.accessTokenTtl = body.accessTokenTtl;
        const { scopes, ...out } = r;
        return json(201, out);
      }
      const res = this.resources.find((r) => r.id === p[1]);
      if (!res) return json(404, { code: 'entity.not_exists' });
      if (p.length === 2 && method === 'PATCH') {
        Object.assign(res, body);
        return json(200, res);
      }
      if (p.length === 2 && method === 'DELETE') {
        this.resources = this.resources.filter((r) => r !== res);
        for (const [rid, list] of this.roleScopes) this.roleScopes.set(rid, list.filter((s) => !res.scopes.some((x) => x.id === s)));
        return json(204);
      }
      if (p[2] === 'scopes' && p.length === 3 && method === 'POST') {
        if (res.scopes.some((s) => s.name === body.name)) return json(422, { code: 'scope.name_exists' });
        const s = { id: id('scp'), name: body.name, description: body.description ?? null, resourceId: res.id };
        res.scopes.push(s);
        return json(201, s);
      }
      const scope = res.scopes.find((s) => s.id === p[3]);
      if (!scope) return json(404, { code: 'entity.not_exists' });
      if (method === 'PATCH') {
        Object.assign(scope, body);
        return json(200, scope);
      }
      if (method === 'DELETE') {
        res.scopes = res.scopes.filter((s) => s !== scope);
        for (const [rid, list] of this.roleScopes) this.roleScopes.set(rid, list.filter((s) => s !== scope.id));
        return json(204);
      }
    }

    // Roles (paged like Logto: page and page_size required in effect)
    if (p[0] === 'roles') {
      if (p.length === 1 && method === 'GET') {
        const page = Number(u.searchParams.get('page') ?? 1);
        const size = Number(u.searchParams.get('page_size') ?? 20);
        if (size > 100) return json(400, { code: 'guard.invalid_pagination' });
        const users = [{ id: 'u1', name: 'Fake Member', primaryEmail: 'member@example.com' }];
        return json(200, this.roles.slice((page - 1) * size, page * size).map((r) => ({ ...r, usersCount: 1, featuredUsers: users, applicationsCount: 0, featuredApplications: [] })));
      }
      if (p.length === 1 && method === 'POST') {
        if (this.roles.some((r) => r.name === body.name)) return json(422, { code: 'role.name_in_use' });
        if (body.scopeIds?.some((s) => !this.scope(s))) return json(400, { code: 'scope.not_found' });
        const r = this.addRole(body.name, body.scopeIds ?? [], { description: body.description, type: body.type ?? 'User', isDefault: body.isDefault ?? false });
        return json(200, r);
      }
      const role = this.roles.find((r) => r.id === p[1]);
      if (!role) return json(404, { code: 'entity.not_exists' });
      if (p.length === 2 && method === 'PATCH') {
        Object.assign(role, body);
        return json(200, role);
      }
      if (p.length === 2 && method === 'DELETE') {
        this.roles = this.roles.filter((r) => r !== role);
        return json(204);
      }
      const list = this.roleScopes.get(role.id);
      if (p[2] === 'scopes' && p.length === 3 && method === 'GET') return json(200, list.map((s) => this.scope(s)));
      if (p[2] === 'scopes' && p.length === 3 && method === 'POST') {
        if (body.scopeIds.some((s) => !this.scope(s) || list.includes(s))) return json(422, { code: 'role.scope_exists' });
        list.push(...body.scopeIds);
        return json(201, body.scopeIds.map((s) => this.scope(s)));
      }
      if (p[2] === 'scopes' && p.length === 4 && method === 'DELETE') {
        this.roleScopes.set(role.id, list.filter((s) => s !== p[3]));
        return json(204);
      }
    }

    if (p[0] === 'sign-in-exp') {
      if (method === 'GET') return json(200, this.sie);
      if (method === 'PATCH') {
        Object.assign(this.sie, body);
        return json(200, this.sie);
      }
    }
    if (p[0] === 'custom-phrases') {
      if (p.length === 1 && method === 'GET') return json(200, this.customPhrases);
      if (p.length === 2 && method === 'PUT') {
        const tag = decodeURIComponent(p[1]);
        // Logto accepts only the tags of its language list (id-ID, not id) and
        // only keys that its English texts have.
        if (!KNOWN_LANGUAGES.includes(tag)) return json(400, { code: 'guard.invalid_input' });
        const known = (t) => Object.entries(t).every(([g, texts]) => KNOWN_TEXTS[g] && Object.keys(texts).every((k) => KNOWN_TEXTS[g].includes(k)));
        if (!body || typeof body !== 'object' || !known(body)) return json(422, { code: 'localization.invalid_translation_structure' });
        const cur = this.customPhrases.find((x) => x.languageTag === tag);
        if (cur) cur.translation = body;
        else this.customPhrases.push({ tenantId: 'default', id: id('phr'), languageTag: tag, translation: body });
        return json(201, this.customPhrases.find((x) => x.languageTag === tag));
      }
    }
    // Email templates: PUT upserts each by (language, type), as Logto does.
    if (p[0] === 'email-templates' && p.length === 1) {
      if (method === 'GET') return json(200, this.emailTemplates);
      if (method === 'PUT') {
        const types = ['SignIn', 'Register', 'ForgotPassword', 'OrganizationInvitation', 'Generic', 'UserPermissionValidation', 'BindNewIdentifier', 'MfaVerification', 'BindMfa'];
        const ok = (t) => t && typeof t.languageTag === 'string' && types.includes(t.templateType) && t.details
          && typeof t.details.subject === 'string' && typeof t.details.content === 'string'
          && [undefined, 'text/html', 'text/plain'].includes(t.details.contentType)
          && Object.keys(t.details).every((k) => ['subject', 'content', 'contentType', 'replyTo', 'sendFrom'].includes(k));
        if (!Array.isArray(body?.templates) || !body.templates.length || !body.templates.every(ok)) return json(400, { code: 'guard.invalid_input' });
        const saved = body.templates.map((t) => {
          const cur = this.emailTemplates.find((x) => x.languageTag === t.languageTag && x.templateType === t.templateType);
          if (cur) {
            cur.details = t.details;
            return cur;
          }
          const row = { tenantId: 'default', id: id('eml'), languageTag: t.languageTag, templateType: t.templateType, details: t.details, createdAt: 1 };
          this.emailTemplates.push(row);
          return row;
        });
        return json(200, saved);
      }
    }
    // Webhooks: Logto makes the signing key and sends it in the POST answer.
    if (p[0] === 'hooks') {
      if (p.length === 1 && method === 'GET') return json(200, this.hooks);
      if (p.length === 1 && method === 'POST') {
        if (!body.name || !Array.isArray(body.events) || !body.events.length || typeof body.config?.url !== 'string') return json(400, { code: 'guard.invalid_input' });
        const h = { tenantId: 'default', id: id('hok'), name: body.name, event: null, events: body.events, config: body.config, signingKey: `${HOOK_KEY}${counter}`, enabled: body.enabled ?? true, createdAt: 1 };
        this.hooks.push(h);
        return json(201, h);
      }
      const h = this.hooks.find((x) => x.id === p[1]);
      if (!h) return json(404, { code: 'entity.not_exists' });
      if (p.length === 2 && method === 'PATCH') {
        if ('signingKey' in body || 'id' in body) return json(400, { code: 'guard.invalid_input' });
        Object.assign(h, body); // each given field replaced whole
        return json(200, h);
      }
    }
    if (p[0] === 'account-center' && p.length === 1) {
      if (method === 'GET') return json(200, this.accountCenter);
      if (method === 'PATCH') {
        const allowed = ['enabled', 'fields', 'webauthnRelatedOrigins', 'deleteAccountUrl', 'customCss', 'profileFields', 'maximumAuthenticationAgeInSeconds'];
        if (Object.keys(body).some((k) => !allowed.includes(k))) return json(400, { code: 'guard.invalid_input' });
        const values = ['Off', 'ReadOnly', 'Edit'];
        if (body.fields && Object.values(body.fields).some((v) => !values.includes(v))) return json(400, { code: 'guard.invalid_input' });
        Object.assign(this.accountCenter, body); // each given column replaced whole
        return json(200, this.accountCenter);
      }
    }
    return json(404, { code: 'route.not_found' });
  }

  writes() {
    return this.calls.filter((c) => !c.startsWith('GET ') && !c.startsWith('POST /oidc/'));
  }
}
