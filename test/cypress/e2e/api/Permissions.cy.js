/// <reference types="cypress" />

import { allSections, changesTo, sections } from '../../support/sections.mjs';

// What a user without full admin access can do. Whose items they can do it to
// is covered by Ownership.cy.js.
describe('Permissions of limited users', () => {
	let adminToken;
	let adminId;
	const users = {};
	// Items owned by the admin, by section
	const items = {};

	const expectStatus = (token, options, status) => {
		cy.apiRequest(token, options).then((res) => {
			expect(res.status, `${options.method || 'GET'} ${options.url}`).to.equal(status);
		});
	};

	const getAsAdmin = (section) => cy.task('backendApiGet', {
		token: adminToken,
		path:  `${section.path}/${items[section.permission].id}`,
	});

	before(() => {
		cy.resetUsers();
		cy.getToken().then((token) => {
			adminToken = token;
			cy.task('backendApiGet', { token, path: '/api/users/me' }).then((me) => {
				adminId = me.id;
			});

			const permissions = {
				noAccess: allSections('hidden', 'all'),
				viewer:   allSections('view', 'all'),
				manager:  allSections('manage', 'user'),
			};
			for (const [name, value] of Object.entries(permissions)) {
				cy.createUser(token, { email: `${name}@example.com`, permissions: value }).then((user) => {
					users[name] = user;
				});
			}

			for (const section of sections) {
				cy.task('backendApiPost', { token, path: section.path, data: section.create(1) }).then((item) => {
					items[section.permission] = item;
				});
			}
		});
	});

	after(() => {
		for (const section of sections) {
			expectStatus(adminToken, { method: 'DELETE', url: `${section.path}/${items[section.permission].id}` }, 200);
		}
	});

	for (const section of sections) {
		describe(section.permission, () => {
			it('Hidden: cannot see, create or change anything', () => {
				const { id } = items[section.permission];

				getAsAdmin(section).then((original) => {
					expectStatus(users.noAccess.token, { url: section.path }, 403);
					expectStatus(users.noAccess.token, { url: `${section.path}/${id}` }, 403);
					expectStatus(users.noAccess.token, { method: 'POST', url: section.path, body: section.create(2) }, 403);
					for (const change of changesTo(section, id)) {
						expectStatus(users.noAccess.token, change, 403);
					}

					getAsAdmin(section).should('deep.equal', original);
				});
			});

			it('View: can see, but cannot create or change anything', () => {
				const { id } = items[section.permission];

				getAsAdmin(section).then((original) => {
					cy.apiRequest(users.viewer.token, { url: section.path }).then((res) => {
						expect(res.status).to.equal(200);
						expect(res.body.map((item) => item.id)).to.include(id);
					});
					expectStatus(users.viewer.token, { url: `${section.path}/${id}` }, 200);
					expectStatus(users.viewer.token, { method: 'POST', url: section.path, body: section.create(2) }, 403);
					for (const change of changesTo(section, id)) {
						expectStatus(users.viewer.token, change, 403);
					}

					getAsAdmin(section).should('deep.equal', original);
				});
			});

			it('Manage: can create, change and delete their own', () => {
				cy.apiRequest(users.manager.token, {
					method: 'POST',
					url:    section.path,
					body:   section.create(3),
				}).then((res) => {
					expect(res.status).to.equal(201);
					expect(res.body.owner_user_id).to.equal(users.manager.id);

					for (const change of changesTo(section, res.body.id)) {
						expectStatus(users.manager.token, change, 200);
					}
					expectStatus(users.manager.token, { url: `${section.path}/${res.body.id}` }, 404);
				});
			});

			it('Access to this section does not give access to the others', () => {
				cy.createUser(adminToken, {
					email:       `only-${section.permission}@example.com`,
					permissions: { ...allSections('hidden', 'all'), [section.permission]: 'manage' },
				}).then((user) => {
					for (const other of sections) {
						const status = other === section ? 200 : 403;
						expectStatus(user.token, { url: other.path }, status);
						expectStatus(user.token, { url: `${other.path}/${items[other.permission].id}` }, status);
					}
				});
			});
		});
	}

	it('View access to certificates does not allow uploading or renewing one', () => {
		const { id } = items.certificates;
		expectStatus(users.viewer.token, { method: 'POST', url: `/api/nginx/certificates/${id}/renew` }, 403);
		cy.createCustomCerts({ domain: 'section.example.com', certFile: 'section.pem', keyFile: 'section-key.pem' });
		cy.task('backendApiPostFiles', {
			token:         users.viewer.token,
			path:          `/api/nginx/certificates/${id}/upload`,
			files:         { certificate: 'section.pem', certificate_key: 'section-key.pem' },
			returnOnError: true,
		}).then((data) => {
			expect(data.error.code).to.equal(403);
		});
	});

	it('Hidden certificates cannot be used through the other certificate endpoints', () => {
		const { id } = items.certificates;
		const { token } = users.noAccess;
		expectStatus(token, { url: '/api/nginx/certificates/dns-providers' }, 403);
		expectStatus(token, { url: `/api/nginx/certificates/${id}/download` }, 403);
		expectStatus(token, { method: 'POST', url: `/api/nginx/certificates/${id}/renew` }, 403);
		expectStatus(token, {
			method: 'POST',
			url:    '/api/nginx/certificates/test-http',
			body:   { domains: ['website1.example.com'] },
		}, 403);
	});

	it('Hidden proxy hosts do not give away their logs', () => {
		expectStatus(users.noAccess.token, { url: `/api/nginx/proxy-hosts/${items.proxy_hosts.id}/logs` }, 403);
	});

	it('Admin only endpoints are refused, even with manage access to every section', () => {
		const requests = [
			{ url: '/api/users' },
			{ method: 'POST', url: '/api/users', body: { name: 'Nope', nickname: 'Nope', email: 'nope@example.com', roles: ['admin'] } },
			{ url: '/api/settings' },
			{ url: '/api/settings/default-site' },
			{ method: 'PUT', url: '/api/settings/default-site', body: { value: '404' } },
			{ url: '/api/audit-log' },
			{ url: '/api/audit-log/1' },
			{ url: '/api/logs/sources' },
			{ url: '/api/logs/tail?type=system' },
			{ url: `/api/logs/tail?type=host&host_type=proxy&host_id=${items.proxy_hosts.id}&channel=access` },
		];
		for (const request of requests) {
			expectStatus(users.manager.token, request, 403);
		}
	});

	it('Another user cannot be seen, changed or taken over', () => {
		const requests = [
			{ url: `/api/users/${adminId}` },
			{ method: 'PUT', url: `/api/users/${adminId}`, body: { name: 'Hacked' } },
			{ method: 'DELETE', url: `/api/users/${adminId}` },
			{ method: 'PUT', url: `/api/users/${adminId}/auth`, body: { type: 'password', secret: 'hacked-password' } },
			{ method: 'PUT', url: `/api/users/${adminId}/permissions`, body: allSections('hidden', 'user') },
			{ method: 'POST', url: `/api/users/${adminId}/login` },
			{ url: `/api/users/${adminId}/2fa` },
			{ method: 'POST', url: `/api/users/${adminId}/2fa` },
			{ method: 'DELETE', url: `/api/users/${adminId}/2fa?code=000000` },
		];
		for (const request of requests) {
			expectStatus(users.manager.token, request, 403);
		}
		// The admin's token would be refused if their password had changed
		cy.task('backendApiGet', { token: adminToken, path: '/api/users/me' }).then((me) => {
			expect(me.name).to.not.equal('Hacked');
		});
	});

	it('Users cannot give themselves more access', () => {
		const { id, token } = users.noAccess;

		expectStatus(token, { method: 'PUT', url: `/api/users/${id}/permissions`, body: allSections('manage', 'all') }, 403);
		// Roles are left out of what a user can change about themselves, the rest is saved
		cy.apiRequest(token, {
			method: 'PUT',
			url:    '/api/users/me',
			body:   { name: 'Renamed', roles: ['admin'] },
		}).then((res) => {
			expect(res.status).to.equal(200);
			expect(res.body.name).to.equal('Renamed');
			expect(res.body.roles).to.not.include('admin');
		});
		cy.apiRequest(null, {
			method: 'POST',
			url:    '/api/tokens',
			body:   { identity: users.noAccess.email, secret: users.noAccess.secret, scope: 'admin' },
		}).its('status').should('equal', 400);
		cy.apiRequest(token, { url: '/api/tokens?scope=admin' }).then((res) => {
			expect(res.status).to.equal(200);
			expectStatus(res.body.token, { url: '/api/users' }, 403);
		});
		expectStatus(token, { url: '/api/users' }, 403);
		expectStatus(token, { url: '/api/nginx/proxy-hosts' }, 403);
	});

	it('Changing permissions applies to tokens that were already issued', () => {
		cy.createUser(adminToken, {
			email:       'revoked@example.com',
			permissions: allSections('manage', 'all'),
		}).then((user) => {
			expectStatus(user.token, { url: '/api/nginx/proxy-hosts' }, 200);
			cy.task('backendApiPut', {
				token: adminToken,
				path:  `/api/users/${user.id}/permissions`,
				data:  { proxy_hosts: 'hidden' },
			});
			expectStatus(user.token, { url: '/api/nginx/proxy-hosts' }, 403);
			expectStatus(user.token, { url: '/api/nginx/streams' }, 200);
		});
	});

	it('Nothing is available without logging in', () => {
		const requests = [
			...sections.map((section) => ({ url: section.path })),
			...sections.map((section) => ({ method: 'POST', url: section.path, body: section.create(2) })),
			...sections.flatMap((section) => changesTo(section, items[section.permission].id)),
			{ url: '/api/users' },
			{ url: '/api/users/me' },
			{ url: '/api/settings' },
			{ url: '/api/audit-log' },
			{ url: '/api/logs/sources' },
			{ url: '/api/reports/hosts' },
			{ url: '/api/tokens' },
		];
		for (const request of requests) {
			expectStatus(null, request, 403);
		}
	});
});
