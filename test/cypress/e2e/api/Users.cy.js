/// <reference types="cypress" />

describe('Users endpoints', () => {
	let token;

	before(() => {
		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;
		});
	});

	it('Should be able to get yourself', () => {
		cy.task('backendApiGet', {
			token: token,
			path:  '/api/users/me'
		}).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/users/{userID}', data);
			expect(data).to.have.property('id');
			expect(data.id).to.be.greaterThan(0);
		});
	});

	it('Should be able to get all users', () => {
		cy.task('backendApiGet', {
			token: token,
			path:  '/api/users'
		}).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/users', data);
			expect(data.length).to.be.greaterThan(0);
		});
	});

	it('Should reject a token that was issued before the password changed', () => {
		// The token carries whole seconds, so it has to predate the change by one.
		cy.wait(1100);

		cy.task('backendApiPut', {
			token: token,
			path:  '/api/users/me/auth',
			data:  {
				type:    'password',
				current: 'changeme',
				secret:  'changeme2'
			}
		}).then(() => {
			cy.task('backendApiGet', {
				token:         token,
				path:          '/api/users/me',
				returnOnError: true
			}).then((data) => {
				expect(data).to.have.property('error');
				expect(data.error).to.have.property('code');
				expect(data.error.code).to.equal(401);
			});

			// Put the password back, the rest of the suite shares this user, and take a
			// token minted after the change: restoring it invalidates the one that made it.
			cy.getToken(null, {secret: 'changeme2'}).then((tempToken) => {
				cy.task('backendApiPut', {
					token: tempToken,
					path:  '/api/users/me/auth',
					data:  {
						type:    'password',
						current: 'changeme2',
						secret:  'changeme'
					}
				}).then(() => {
					cy.getToken().then((freshToken) => {
						token = freshToken;
					});
				});
			});
		});
	});

	it('Should be able to update yourself', () => {
		cy.task('backendApiPut', {
			token: token,
			path:  '/api/users/me',
			data:  {
				name: 'changed name'
			}
		}).then((data) => {
			cy.validateSwaggerSchema('put', 200, '/users/{userID}', data);
			expect(data).to.have.property('id');
			expect(data.id).to.be.greaterThan(0);
			expect(data.name).to.be.equal('changed name');
		});
	});

	it('Should not create a user without a token once set up', () => {
		cy.apiRequest(null, {
			method: 'POST',
			url:    '/api/users',
			body:   {
				name:     'Uninvited',
				nickname: 'Uninvited',
				email:    'uninvited@example.com',
				roles:    ['admin'],
				auth:     { type: 'password', secret: 'changeme' },
			},
		}).its('status').should('equal', 403);
	});

	it('Should refuse an email address that is in use', () => {
		cy.apiRequest(token, {
			method: 'POST',
			url:    '/api/users',
			body:   { name: 'Copy', nickname: 'Copy', email: 'CYPRESS@example.com' },
		}).its('status').should('equal', 400);
	});

	it('Should not be able to delete yourself', () => {
		cy.apiRequest(token, { method: 'DELETE', url: '/api/users/me' }).its('status').should('equal', 403);
		cy.task('backendApiGet', { token, path: '/api/users/me' }).its('email').should('equal', 'cypress@example.com');
	});

	it('Should be able to log in as another user', () => {
		cy.createUser(token, { email: 'login-as@example.com' }).then((user) => {
			cy.task('backendApiPost', { token, path: `/api/users/${user.id}/login` }).then((data) => {
				cy.validateSwaggerSchema('post', 200, '/users/{userID}/login', data);
				cy.task('backendApiGet', { token: data.token, path: '/api/users/me' }).its('id').should('equal', user.id);
				// and not keep the admin's access
				cy.apiRequest(data.token, { url: '/api/users' }).its('status').should('equal', 403);
			});
		});
	});

	it('Should stop accepting the token of a user who is disabled or deleted', () => {
		const me = { url: '/api/users/me' };

		cy.createUser(token, { email: 'leaving@example.com' }).then((user) => {
			cy.apiRequest(user.token, me).its('status').should('equal', 200);

			cy.task('backendApiPut', { token, path: `/api/users/${user.id}`, data: { is_disabled: true } });
			cy.apiRequest(user.token, me).its('status').should('equal', 400);

			cy.task('backendApiPut', { token, path: `/api/users/${user.id}`, data: { is_disabled: false } });
			cy.apiRequest(user.token, me).its('status').should('equal', 200);

			cy.task('backendApiDelete', { token, path: `/api/users/${user.id}` }).then((data) => {
				cy.validateSwaggerSchema('delete', 200, '/users/{userID}', data);
			});
			cy.apiRequest(user.token, me).its('status').should('equal', 400);
		});
	});

	it('Should need the current password to change your own', () => {
		for (const current of [undefined, 'not-the-password']) {
			cy.apiRequest(token, {
				method: 'PUT',
				url:    '/api/users/me/auth',
				body:   { type: 'password', current, secret: 'changeme2' },
			}).its('status').should('equal', 400);
		}
	});

});
