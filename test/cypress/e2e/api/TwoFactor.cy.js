/// <reference types="cypress" />

describe('Two-factor authentication', () => {
	let adminToken;
	let user;
	let secret;
	let backupCodes;

	const login = () => cy.apiRequest(null, {
		method: 'POST',
		url:    '/api/tokens',
		body:   { identity: user.email, secret: user.secret },
	});

	// Logs in with the password, then answers the challenge
	const loginWithCode = (code) => login().then((res) => {
		expect(res.body).to.have.property('requires_2fa', true);
		return cy.apiRequest(null, {
			method: 'POST',
			url:    '/api/tokens/2fa',
			body:   { challenge_token: res.body.challenge_token, code },
		});
	});

	const expectStatus = (status) => {
		cy.task('backendApiGet', { token: user.token, path: '/api/users/me/2fa' }).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/users/{userID}/2fa', data);
			expect(data).to.deep.equal(status);
		});
	};

	// A code that can't be right, whatever the time is
	const wrongCode = () => cy.task('totp', secret).then((code) => (code === '000000' ? '111111' : '000000'));

	before(() => {
		cy.resetUsers();
		cy.getToken().then((token) => {
			adminToken = token;
			cy.createUser(token, { email: 'twofactor@example.com' }).then((created) => {
				user = created;
			});
		});
	});

	it('Is off by default', () => {
		expectStatus({ enabled: false, backup_codes_remaining: 0 });
		login().its('body').should('have.property', 'token');
	});

	it('Is not turned on until a code is verified', () => {
		cy.task('backendApiPost', { token: user.token, path: '/api/users/me/2fa' }).then((data) => {
			cy.validateSwaggerSchema('post', 200, '/users/{userID}/2fa', data);
			secret = data.secret;
			expect(data.otpauth_url).to.contain(secret);

			wrongCode().then((code) => {
				cy.apiRequest(user.token, {
					method: 'POST',
					url:    '/api/users/me/2fa/enable',
					body:   { code },
				}).its('status').should('equal', 400);
			});
			expectStatus({ enabled: false, backup_codes_remaining: 0 });
			login().its('body').should('have.property', 'token');
		});
	});

	it('Can be turned on with a code', () => {
		cy.task('totp', secret).then((code) => {
			cy.task('backendApiPost', {
				token: user.token,
				path:  '/api/users/me/2fa/enable',
				data:  { code },
			}).then((data) => {
				cy.validateSwaggerSchema('post', 200, '/users/{userID}/2fa/enable', data);
				backupCodes = data.backup_codes;
				expect(backupCodes).to.have.length(8);
			});
		});
		expectStatus({ enabled: true, backup_codes_remaining: 8 });
	});

	it('A password alone gives a challenge that is of no other use', () => {
		login().then((res) => {
			cy.validateSwaggerSchema('post', 200, '/tokens', res.body);
			expect(res.body).to.not.have.property('token');

			const requests = [
				{ url: '/api/users/me' },
				{ url: '/api/tokens' },
				{ url: '/api/nginx/proxy-hosts' },
				{ method: 'POST', url: '/api/users/me/2fa/backup-codes', body: { code: '000000' } },
			];
			for (const request of requests) {
				cy.apiRequest(res.body.challenge_token, request).then((refused) => {
					expect(refused.status, request.url).to.be.oneOf([400, 401, 403]);
				});
			}
		});
	});

	it('Can log in with a code', () => {
		cy.task('totp', secret).then((code) => {
			loginWithCode(code).then((res) => {
				expect(res.status).to.equal(200);
				cy.validateSwaggerSchema('post', 200, '/tokens/2fa', res.body);
				cy.task('backendApiGet', { token: res.body.token, path: '/api/users/me' }).then((me) => {
					expect(me.id).to.equal(user.id);
				});
			});
		});
	});

	it('Cannot log in with a wrong code', () => {
		wrongCode().then((code) => {
			loginWithCode(code).then((res) => {
				expect(res.status).to.equal(400);
				expect(res.body.error.message_i18n).to.equal('error.invalid-2fa');
			});
		});
	});

	it('A normal token is not accepted as a challenge', () => {
		cy.task('totp', secret).then((code) => {
			cy.apiRequest(null, {
				method: 'POST',
				url:    '/api/tokens/2fa',
				body:   { challenge_token: user.token, code },
			}).its('status').should('equal', 400);
		});
	});

	it('A backup code works once', () => {
		loginWithCode(backupCodes[0]).its('status').should('equal', 200);
		expectStatus({ enabled: true, backup_codes_remaining: 7 });
		loginWithCode(backupCodes[0]).its('status').should('equal', 400);
	});

	it('New backup codes replace the old ones', () => {
		cy.task('totp', secret).then((code) => {
			cy.task('backendApiPost', {
				token: user.token,
				path:  '/api/users/me/2fa/backup-codes',
				data:  { code },
			}).then((data) => {
				cy.validateSwaggerSchema('post', 200, '/users/{userID}/2fa/backup-codes', data);
				loginWithCode(backupCodes[1]).its('status').should('equal', 400);
				loginWithCode(data.backup_codes[0]).its('status').should('equal', 200);
			});
		});
	});

	it('Cannot be started again while it is on', () => {
		cy.apiRequest(user.token, { method: 'POST', url: '/api/users/me/2fa' }).its('status').should('equal', 400);
	});

	it('Changing the password does not turn it off', () => {
		cy.task('backendApiPut', {
			token: adminToken,
			path:  `/api/users/${user.id}/auth`,
			data:  { type: 'password', secret: 'changed-password' },
		}).then(() => {
			user.secret = 'changed-password';
			cy.task('totp', secret).then((code) => {
				loginWithCode(code).then((res) => {
					user.token = res.body.token;
				});
			});
		});
	});

	it('Can only be turned off with a code', () => {
		wrongCode().then((code) => {
			cy.apiRequest(user.token, { method: 'DELETE', url: `/api/users/me/2fa?code=${code}` })
				.its('status').should('equal', 400);
		});
		cy.apiRequest(user.token, { method: 'DELETE', url: '/api/users/me/2fa' }).its('status').should('equal', 400);
		login().its('body').should('have.property', 'requires_2fa', true);

		cy.task('totp', secret).then((code) => {
			cy.task('backendApiDelete', { token: user.token, path: `/api/users/me/2fa?code=${code}` }).then((data) => {
				cy.validateSwaggerSchema('delete', 200, '/users/{userID}/2fa', data);
				expect(data).to.equal(true);
			});
		});
		expectStatus({ enabled: false, backup_codes_remaining: 0 });
		login().its('body').should('have.property', 'token');
	});
});
