/// <reference types="cypress" />

describe('Tokens endpoints', () => {
	const user = {
		email:  'cypress@example.com',
		secret: 'changeme',
	};
	const disabledUser = {
		email:  'disabled@example.com',
		secret: 'changeme',
	};
	const unknownEmail = 'nobody@example.com';

	const login = (identity, secret) => {
		return cy.request({
			method:           'POST',
			url:              '/api/tokens',
			body:             {identity, secret},
			failOnStatusCode: false,
		});
	};

	before(() => {
		cy.resetUsers();
		cy.getToken().then((token) => {
			cy.task('backendApiPost', {
				token: token,
				path:  '/api/users',
				data:  {
					name:        'Disabled User',
					nickname:    'Disabled',
					email:       disabledUser.email,
					is_disabled: true,
					auth:        {
						type:   'password',
						secret: disabledUser.secret,
					},
				},
			});
		});
	});

	it('Should give the same answer for an unknown email, a disabled account and a wrong password', () => {
		// Only the error is compared: CI runs the backend in debug mode, which adds a stack trace that a real
		// client never gets.
		login(user.email, 'not-the-password').then((wrongPassword) => {
			expect(wrongPassword.status).to.equal(400);
			expect(wrongPassword.body.error.message_i18n).to.equal('error.invalid-auth');

			login(unknownEmail, user.secret).then((unknown) => {
				expect(unknown.status).to.equal(wrongPassword.status);
				expect(unknown.body.error).to.deep.equal(wrongPassword.body.error);
			});

			login(disabledUser.email, disabledUser.secret).then((disabled) => {
				expect(disabled.status).to.equal(wrongPassword.status);
				expect(disabled.body.error).to.deep.equal(wrongPassword.body.error);
			});
		});
	});

	it('Should be able to refresh a token', () => {
		cy.getToken().then((token) => {
			cy.task('backendApiGet', { token, path: '/api/tokens' }).then((data) => {
				cy.validateSwaggerSchema('get', 200, '/tokens', data);
				expect(data.token).to.not.equal(token);
				cy.apiRequest(data.token, { url: '/api/users/me' }).its('status').should('equal', 200);
			});
		});
	});

	it('Should expire when asked', () => {
		cy.request({
			method: 'POST',
			url:    '/api/tokens',
			body:   { identity: user.email, secret: user.secret, expiry: '1s' },
		}).then(({ body }) => {
			cy.wait(2100);
			cy.apiRequest(body.token, { url: '/api/users/me' }).its('status').should('equal', 403);
		});
	});

	it('Should refuse an expiry that makes no sense', () => {
		cy.apiRequest(null, {
			method: 'POST',
			url:    '/api/tokens',
			body:   { identity: user.email, secret: user.secret, expiry: 'whenever' },
		}).its('status').should('equal', 400);
	});

	it('Should refuse tokens that were tampered with', () => {
		cy.getToken().then((token) => {
			const [header, payload, signature] = token.split('.');
			const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
			const encode = (value) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');

			const forged = [
				'not-a-token',
				`${header}.${payload}.`,
				`${header}.${encode({ ...claims, scope: ['admin'] })}.${signature}`,
				`${encode({ alg: 'none', typ: 'JWT' })}.${payload}.`,
			];
			for (const value of forged) {
				cy.apiRequest(value, { url: '/api/users/me' }).its('status').should('equal', 403);
			}
		});
	});
});
