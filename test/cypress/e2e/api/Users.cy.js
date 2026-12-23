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

	it('Should only register passkeys that sign-in can find', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/users/me/passkeys/register/options',
		}).then((data) => {
			cy.validateSwaggerSchema('post', 200, '/users/{userID}/passkeys/register/options', data);
			expect(data.options.authenticatorSelection.residentKey).to.equal('required');
		});
	});

	it('Should refuse a first user passkey once setup is complete', () => {
		cy.request({
			method:           'POST',
			url:              '/api/users/setup/passkey/options',
			body:             {name: 'Intruder', email: 'intruder@example.com'},
			failOnStatusCode: false,
		}).then((res) => {
			expect(res.status).to.equal(403);
		});
	});

});

describe('First user passkey', () => {
	const firstUser = {name: 'First User', nickname: 'First', email: 'first@example.com'};

	beforeEach(() => {
		cy.resetUsers();
	});

	it('Should not create the user when the passkey is invalid', () => {
		cy.request('POST', '/api/users/setup/passkey/options', {
			name:  firstUser.name,
			email: firstUser.email,
		}).then((res) => {
			cy.validateSwaggerSchema('post', 200, '/users/setup/passkey/options', res.body);
			expect(res.body.options.authenticatorSelection.residentKey).to.equal('required');

			cy.request({
				method:           'POST',
				url:              '/api/users',
				body:             {
					...firstUser,
					passkey: {
						challenge_token: res.body.challenge_token,
						credential:      JSON.stringify({id: 'bogus', rawId: 'bogus', type: 'public-key', response: {}}),
					},
				},
				failOnStatusCode: false,
			}).then((created) => {
				expect(created.status).to.equal(400);
			});

			cy.request('/api/').then((health) => {
				expect(health.body.setup).to.equal(false);
			});
		});
	});

});
