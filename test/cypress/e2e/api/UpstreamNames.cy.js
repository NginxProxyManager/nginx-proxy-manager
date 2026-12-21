/// <reference types="cypress" />

describe('Upstream name conflicts', () => {
	let adminToken;
	let memberToken;
	let memberId;
	const hosts = new Set();
	const payload = (domain, name) => ({
		domain_names: [domain],
		forward_scheme: 'http',
		forward_host: '127.0.0.1',
		forward_port: 8080,
		access_list_id: 0,
		certificate_id: 0,
		advanced_config: '',
		locations: [],
		upstream_name: name,
		upstream_servers: [{ host: '127.0.0.1', port: 8080 }],
		forwarding_mode: 'upstream',
	});
	const create = (token, domain, name) => cy.task('backendApiPost', {
		token, path: '/api/nginx/proxy-hosts', data: payload(domain, name),
	}).then((host) => { hosts.add(host.id); return host; });
	const update = (token, id, name, returnOnError = false) => cy.task('backendApiPut', {
		token, path: `/api/nginx/proxy-hosts/${id}`, data: { upstream_name: name }, returnOnError,
	});
	const remove = (id) => cy.task('backendApiDelete', {
		token: adminToken, path: `/api/nginx/proxy-hosts/${id}`,
	}).then(() => hosts.delete(id));
	const expectConflict = (response) => {
		expect(response.error.code).to.equal(400);
		expect(response.error.message).to.equal('Upstream name is already in use');
	};

	before(() => {
		cy.resetUsers();
		cy.getToken().then((token) => {
			adminToken = token;
			cy.task('backendApiPost', {
				token, path: '/api/users',
				data: {
					name: 'Upstream Tester', nickname: 'Tester', email: 'upstream-tester@example.com',
					roles: [], auth: { type: 'password', secret: 'changeme' },
				},
			}).then((user) => { memberId = user.id; });
		});
		cy.getToken(null, { identity: 'upstream-tester@example.com', secret: 'changeme' })
			.then((token) => { memberToken = token; });
	});

	for (const role of ['admin', 'member']) {
		it(`${role}: duplicate create and rename return 400 without disrupting the API`, () => {
			const token = role === 'admin' ? adminToken : memberToken;
			const reserved = `e2e_reserved_${role}`;
			const own = `e2e_own_${role}`;
			let reservedId;
			let ownId;
			create(adminToken, `${role}-reserved.example.com`, reserved).then((host) => { reservedId = host.id; });
			cy.task('backendApiPost', {
				token, path: '/api/nginx/proxy-hosts',
				data: payload(`${role}-duplicate.example.com`, reserved.toUpperCase()), returnOnError: true,
			}).then(expectConflict);
			create(token, `${role}-own.example.com`, own).then((host) => {
				ownId = host.id;
				update(token, ownId, reserved.toUpperCase(), true).then(expectConflict);
				cy.task('backendApiGet', { token: adminToken, path: '/api/nginx/certificates' }).then((before) => {
					cy.task('backendApiPut', {
						token, path: `/api/nginx/proxy-hosts/${ownId}`,
						data: { upstream_name: reserved, certificate_id: 'new' }, returnOnError: true,
					}).then(expectConflict);
					cy.task('backendApiGet', { token: adminToken, path: '/api/nginx/certificates' }).then((after) => {
						expect(after.length).to.equal(before.length);
					});
				});
				cy.task('backendApiGet', { token, path: `/api/nginx/proxy-hosts/${ownId}` })
					.then((saved) => { expect(saved.upstream_name).to.equal(own); });
				update(token, ownId, own.toUpperCase()).then((saved) => {
					expect(saved.upstream_name).to.equal(own);
				});
			});
			cy.then(() => remove(reservedId));
			cy.then(() => update(token, ownId, reserved)).then((saved) => {
				expect(saved.upstream_name).to.equal(reserved);
			});
		});
	}

	after(() => {
		for (const id of hosts) remove(id);
		if (memberId) cy.task('backendApiDelete', { token: adminToken, path: `/api/users/${memberId}` });
	});
});
