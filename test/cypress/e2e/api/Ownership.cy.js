/// <reference types="cypress" />

import { allSections, changesTo, sections } from '../../support/sections.mjs';

// Users who can manage everything, but only what they created themselves
describe('Items owned by other users', () => {
	// admin, alice, bob: each owns one item of every section
	const owners = {};
	const items = { admin: {}, alice: {}, bob: {} };
	const bobsDomain = 'bobs-certificate.example.com';

	const list = (token, path) => cy.apiRequest(token, { url: path }).then((res) => {
		expect(res.status, path).to.equal(200);
		return cy.wrap(res.body, { log: false });
	});

	const ids = (rows) => rows.map((row) => row.id);

	const createItems = (name, number) => {
		for (const section of sections) {
			cy.task('backendApiPost', {
				token: owners[name].token,
				path:  section.path,
				data:  section.create(number),
			}).then((item) => {
				items[name][section.permission] = item;
			});
		}
	};

	before(() => {
		cy.resetUsers();
		cy.getToken().then((token) => {
			owners.admin = { token };
			createItems('admin', 1);

			['alice', 'bob'].forEach((name, index) => {
				cy.createUser(token, {
					email:       `${name}@example.com`,
					permissions: allSections('manage', 'user'),
				}).then((user) => {
					owners[name] = user;
					createItems(name, index + 2);
				});
			});
		});
	});

	after(() => {
		for (const owned of Object.values(items)) {
			for (const section of sections) {
				cy.apiRequest(owners.admin.token, {
					method: 'DELETE',
					url:    `${section.path}/${owned[section.permission].id}`,
				}).its('status').should('equal', 200);
			}
		}
		cy.task('backendApiGet', { token: owners.admin.token, path: '/api/nginx/certificates' }).then((certs) => {
			for (const cert of certs.filter((c) => c.nice_name === bobsDomain)) {
				cy.apiRequest(owners.admin.token, { method: 'DELETE', url: `/api/nginx/certificates/${cert.id}` });
			}
		});
	});

	for (const section of sections) {
		describe(section.permission, () => {
			it('Only their own are listed', () => {
				for (const name of ['alice', 'bob']) {
					list(owners[name].token, section.path).then((rows) => {
						expect(ids(rows)).to.include(items[name][section.permission].id);
						for (const row of rows) {
							expect(row.owner_user_id).to.equal(owners[name].id);
						}
					});
				}
			});

			it('Admins see everything', () => {
				list(owners.admin.token, section.path).then((rows) => {
					expect(ids(rows)).to.include.members(
						Object.values(items).map((owned) => owned[section.permission].id),
					);
				});
			});

			it('Those of others cannot be opened or changed', () => {
				for (const other of ['admin', 'bob']) {
					const { id } = items[other][section.permission];
					const asAdmin = { token: owners.admin.token, path: `${section.path}/${id}` };

					cy.task('backendApiGet', asAdmin).then((original) => {
						const requests = [{ method: 'GET', url: `${section.path}/${id}` }, ...changesTo(section, id)];
						for (const request of requests) {
							cy.apiRequest(owners.alice.token, request).then((res) => {
								expect(res.status, `${request.method} ${request.url}`).to.equal(404);
							});
						}
						cy.task('backendApiGet', asAdmin).should('deep.equal', original);
					});
				}
			});
		});
	}

	it('Searching does not find those of others', () => {
		list(owners.alice.token, '/api/nginx/proxy-hosts?query=section-proxy').then((rows) => {
			expect(ids(rows)).to.deep.equal([items.alice.proxy_hosts.id]);
		});
		list(owners.alice.token, `/api/nginx/proxy-hosts?query=${items.bob.proxy_hosts.domain_names[0]}`)
			.should('be.empty');
		list(owners.alice.token, '/api/nginx/access-lists?query=Section').then((rows) => {
			expect(ids(rows)).to.deep.equal([items.alice.access_lists.id]);
		});
		list(owners.alice.token, '/api/nginx/certificates?query=Section').then((rows) => {
			expect(ids(rows)).to.deep.equal([items.alice.certificates.id]);
		});
	});

	it('The dashboard only counts their own', () => {
		list(owners.alice.token, '/api/reports/hosts').then((counts) => {
			expect(counts).to.deep.equal({ proxy: 1, redirection: 1, stream: 1, dead: 1 });
		});
	});

	it('Logs of others cannot be read', () => {
		const logs = (host) => ({ url: `/api/nginx/proxy-hosts/${host.id}/logs` });
		cy.apiRequest(owners.alice.token, logs(items.alice.proxy_hosts)).its('status').should('equal', 200);
		cy.apiRequest(owners.alice.token, logs(items.bob.proxy_hosts)).its('status').should('equal', 404);
	});

	it('Certificates of others cannot be downloaded, renewed or replaced', () => {
		const url = `/api/nginx/certificates/${items.bob.certificates.id}`;
		cy.apiRequest(owners.alice.token, { url: `${url}/download` }).its('status').should('equal', 404);
		cy.apiRequest(owners.alice.token, { method: 'POST', url: `${url}/renew` }).its('status').should('equal', 404);

		cy.createCustomCerts({ domain: 'section.example.com', certFile: 'section.pem', keyFile: 'section-key.pem' });
		cy.task('backendApiPostFiles', {
			token:         owners.alice.token,
			path:          `${url}/upload`,
			files:         { certificate: 'section.pem', certificate_key: 'section-key.pem' },
			returnOnError: true,
		}).then((data) => {
			expect(data.error.code).to.equal(404);
		});
	});

	it('A domain used by someone else is refused without saying whose it is', () => {
		cy.apiRequest(owners.alice.token, {
			method: 'POST',
			url:    '/api/nginx/proxy-hosts',
			body:   sections[0].create(3),
		}).then((res) => {
			expect(res.status).to.equal(400);
			expect(res.body.error.message).to.equal('section-proxy-3.example.com is already in use');
		});
	});

	it('An access list of someone else cannot be attached to a host', () => {
		cy.apiRequest(owners.alice.token, {
			method: 'PUT',
			url:    `/api/nginx/proxy-hosts/${items.alice.proxy_hosts.id}`,
			body:   { access_list_id: items.bob.access_lists.id },
		}).then((res) => {
			// Attached lists are part of the response, with user names and addresses
			expect(JSON.stringify(res.body)).to.not.contain('section-user-3');
			expect(res.status).to.be.oneOf([400, 403, 404]);
		});
	});

	it('A certificate of someone else cannot be attached to a host', () => {
		cy.createUploadedCertificate(owners.bob.token, bobsDomain).then((certId) => {
			cy.apiRequest(owners.alice.token, {
				method: 'PUT',
				url:    `/api/nginx/proxy-hosts/${items.alice.proxy_hosts.id}`,
				body:   { certificate_id: certId },
			}).then((res) => {
				expect(JSON.stringify(res.body)).to.not.contain(bobsDomain);
				expect(res.status).to.be.oneOf([400, 403, 404]);
			});
		});
	});

	it('Being given one proxy host does not reveal the others', () => {
		cy.createUser(owners.admin.token, {
			email:       'granted@example.com',
			permissions: {
				...allSections('manage', 'user'),
				proxy_hosts: 'view',
				meta:        { proxy_host_ids: [items.bob.proxy_hosts.id] },
			},
		}).then((user) => {
			list(user.token, '/api/nginx/proxy-hosts').then((rows) => {
				expect(ids(rows)).to.deep.equal([items.bob.proxy_hosts.id]);
			});
			cy.apiRequest(user.token, { url: `/api/nginx/proxy-hosts/${items.alice.proxy_hosts.id}` })
				.its('status').should('equal', 404);
			// Only to look at
			cy.apiRequest(user.token, {
				method: 'PUT',
				url:    `/api/nginx/proxy-hosts/${items.bob.proxy_hosts.id}`,
				body:   { forward_port: 8080 },
			}).its('status').should('equal', 403);
			// Nor anything else its owner has
			for (const section of sections.slice(1)) {
				list(user.token, section.path).should('be.empty');
			}
		});
	});

	it('Visibility of all items shows those of every user', () => {
		cy.createUser(owners.admin.token, {
			email:       'sees-all@example.com',
			permissions: allSections('view', 'all'),
		}).then((user) => {
			for (const section of sections) {
				list(user.token, section.path).then((rows) => {
					expect(ids(rows)).to.include.members(
						Object.values(items).map((owned) => owned[section.permission].id),
					);
				});
			}
		});
	});
});
