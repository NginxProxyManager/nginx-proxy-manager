/// <reference types="cypress" />

describe('Audit Log endpoints', () => {
	let token;
	let user;

	const getEvents = () => cy.task('backendApiGet', { token, path: '/api/audit-log?expand=user' });

	before(() => {
		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;
			cy.createUser(token, { email: 'audited@example.com' }).then((created) => {
				user = created;
			});
		});
	});

	it('Should record everything a user does to a host', () => {
		cy.createProxyHost(user.token, { domain_names: ['audited.example.com'] }).then((host) => {
			const path = `/api/nginx/proxy-hosts/${host.id}`;
			cy.task('backendApiPut', { token: user.token, path, data: { caching_enabled: true } });
			cy.task('backendApiPost', { token: user.token, path: `${path}/disable` });
			cy.task('backendApiPost', { token: user.token, path: `${path}/enable` });
			cy.task('backendApiDelete', { token: user.token, path });

			getEvents().then((events) => {
				cy.validateSwaggerSchema('get', 200, '/audit-log', events);
				// Newest first
				const own = events.filter((event) => event.object_type === 'proxy-host' && event.object_id === host.id);
				expect(own.map((event) => event.action)).to.deep.equal([
					'deleted', 'enabled', 'disabled', 'updated', 'created',
				]);
				for (const event of own) {
					expect(event.user_id).to.equal(user.id);
					expect(event.user.email).to.equal(user.email);
				}
			});
		});
	});

	it('Should be able to get one event', () => {
		getEvents().then(([event]) => {
			cy.task('backendApiGet', { token, path: `/api/audit-log/${event.id}` }).then((data) => {
				cy.validateSwaggerSchema('get', 200, '/audit-log/{id}', data);
				expect(data.id).to.equal(event.id);
			});
		});
		cy.apiRequest(token, { url: '/api/audit-log/999999' }).its('status').should('equal', 404);
	});

	it('Should not contain any secrets', () => {
		const listPassword = 'audit-list-password';
		const userPassword = 'audit-user-password';
		const dnsKey = 'audit-dns-key';

		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/access-lists',
			data:  { name: 'Audited', items: [{ username: 'audited', password: listPassword }], clients: [] },
		}).then((list) => {
			cy.task('backendApiDelete', { token, path: `/api/nginx/access-lists/${list.id}` });
		});
		cy.task('backendApiPut', {
			token: token,
			path:  `/api/users/${user.id}/auth`,
			data:  { type: 'password', secret: userPassword },
		});
		cy.createProxyHost(token, {
			domain_names: ['audited-dns.example.com'],
			meta:         { dns_challenge: true, dns_provider: 'powerdns', dns_provider_credentials: dnsKey },
		}).then((host) => {
			cy.task('backendApiDelete', { token, path: `/api/nginx/proxy-hosts/${host.id}` });
		});
		cy.createUploadedCertificate(token, 'audited-cert.example.com').then((id) => {
			cy.task('backendApiDelete', { token, path: `/api/nginx/certificates/${id}` });
		});

		getEvents().then((events) => {
			const log = JSON.stringify(events);
			// They were recorded
			expect(log).to.contain('Audited');
			expect(log).to.contain('audited-dns.example.com');
			expect(log).to.contain('audited-cert.example.com');

			expect(log).to.not.contain(listPassword);
			expect(log).to.not.contain(userPassword);
			expect(log).to.not.contain(dnsKey);
			expect(log).to.not.contain('PRIVATE KEY');
		});
	});
});
