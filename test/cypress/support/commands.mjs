// ***********************************************
// This example commands.js shows you how to
// create various custom commands and overwrite
// existing commands.
//
// For more comprehensive examples of custom
// commands please read more here:
// https://on.cypress.io/custom-commands
// ***********************************************
//

import 'cypress-wait-until';

Cypress.Commands.add('randomString', (length) => {
	let result = '';
	const characters = 'ABCDEFGHIJK LMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	const charactersLength = characters.length;
	for (let i = 0; i < length; i++) {
		result += characters.charAt(Math.floor(Math.random() * charactersLength));
	}
	return result;
});

/**
 * Check the swagger schema file:
 *
 * @param {string}  url
 * @param {string}  savePath
 */
Cypress.Commands.add("validateSwaggerFile", (url, savePath) => {
	cy.task('log', `validateSwaggerFile: ${url} -- ${savePath}`)
		.then(() => {
			return cy
				.request(url)
				.then((response) => cy.writeFile(savePath, response.body, { log: false }))
				.then(() => cy.task('exec', { command: `yarn swagger-lint '${savePath}'`, failOnNonZeroExit: false }))
				.then((result) => cy.task('log', `Swagger Vacuum Results:\n${result.stdout || ''}`)
					.then(() => expect(result.exitCode).to.eq(0)));
		});
});

/**
 * Check the swagger schema for a specific endpoint:
 *
 * @param {string}  method        API Method in swagger doc, "get", "put", "post", "delete"
 * @param {integer} code          Swagger doc endpoint response code, exactly as defined in swagger doc
 * @param {string}  path          Swagger doc endpoint path, exactly as defined in swagger doc
 * @param {*}       data          The API response data to check against the swagger schema
 */
Cypress.Commands.add('validateSwaggerSchema', (method, code, path, data) => {
	cy.env(['swaggerBase']).then(({ swaggerBase }) => {
		cy.task('validateSwaggerSchema', {
			file:           swaggerBase,
			endpoint:       path,
			method:         method,
			statusCode:     code,
			responseSchema: data,
			verbose:        true
		}).should('equal', null);
	});
});

Cypress.Commands.add('createInitialUser', (defaultUser) => {
	let user = {
		name:        'Cypress McGee',
		nickname:    'Cypress',
		email:       'cypress@example.com',
		auth:        {
			type:   'password',
			secret: 'changeme'
		},
	};

	if (typeof defaultUser === 'object' && defaultUser) {
		user = Object.assign({}, user, defaultUser);
	}

	return cy.task('backendApiPost', {
		path: '/api/users',
		data: user,
	}).then((data) => {
		// Check the swagger schema:
		cy.validateSwaggerSchema('post', 201, '/users', data);
		expect(data).to.have.property('id');
		expect(data.id).to.be.greaterThan(0);
		cy.wrap(data);
	});
});

Cypress.Commands.add('getToken', (defaultUser, defaultAuth) => {
	if (typeof defaultAuth === 'object' && defaultAuth) {
		if (!defaultUser) {
			defaultUser = {};
		}
		defaultUser.auth = defaultAuth;
	}

	cy.task('backendApiGet', {
		path: '/api/',
	}).then((data) => {
		// Check the swagger schema:
		cy.validateSwaggerSchema('get', 200, '/', data);

		if (!data.setup) {
			cy.log('Setup = false');
			// create a new user
			cy.createInitialUser(defaultUser).then(() => {
				return cy.getToken(defaultUser);
			});
		} else {
			let auth = {
				identity: 'cypress@example.com',
				secret:   'changeme',
			};

			if (typeof defaultUser === 'object' && defaultUser && typeof defaultUser.auth === 'object' && defaultUser.auth) {
				auth = Object.assign({}, auth, defaultUser.auth);
			}

			cy.log('Setup = true');
			// login with existing user
			cy.task('backendApiPost', {
				path: '/api/tokens',
				data: auth,
			}).then((res) => {
				cy.wrap(res.token);
			});
		}
	});
});

Cypress.Commands.add('resetUsers', () => {
	cy.task('backendApiDelete', {
		path: '/api/users'
	}).then((data) => {
		expect(data).to.be.equal(true);
		cy.wrap(data);
	});
});

// Creates CA files for testing, if they already exist they will be deleted
// and recreated with the same content. This is to ensure that the files exist
// for testing and are in a known state.
Cypress.Commands.add('createCustomCerts', ({domain, certFile, keyFile}) => {
	domain = domain || 'website1.example.com';
	certFile = certFile || 'website1.pem';
	keyFile = keyFile || 'website1.key.pem';

	return cy.task('getFixturesFolder').then((fixturesFolder) => {
		const fullCertFile = `${fixturesFolder}/${certFile}`;
		const fullKeyFile = `${fixturesFolder}/${keyFile}`;
		const cmd = `mkcert -cert-file="${fullCertFile}" -key-file="${fullKeyFile}" "${domain}"`;
		cy.log(`Creating custom certs with command: ${cmd}`);
		return cy.task('exec', { command: cmd }).then((result) => {
			cy.log(`mkcert output:\n${JSON.stringify(result)}`);
			expect(result.exitCode).to.eq(0);
			return cy.task('exec', { command: 'mkcert -install' }).then((result2) => {
				cy.log(`mkcert install output:\n${JSON.stringify(result2)}`);
				expect(result2.exitCode).to.eq(0);
			}).then(() => {
				return cy.wrap({
					certFile: fullCertFile,
					keyFile: fullKeyFile,
				});
			});
		});
	});
});

/**
 * Makes an API request and yields the whole response, so that a test can check
 * the status code. Errors don't fail the test.
 *
 * @param {string}  token
 * @param {object}  options  As accepted by cy.request
 */
Cypress.Commands.add('apiRequest', (token, options) => {
	return cy.request({
		failOnStatusCode: false,
		headers:          token ? { Authorization: `Bearer ${token}` } : {},
		...options,
	});
});

/**
 * Creates a user, optionally with limited permissions, and logs in as them
 *
 * @param {string}  token               Admin token
 * @param {object}  user
 * @param {string}  user.email
 * @param {array}   [user.roles]        Defaults to a non-admin
 * @param {object}  [user.permissions]  As accepted by /users/{userID}/permissions
 * @returns {object} { id, email, secret, token }
 */
Cypress.Commands.add('createUser', (token, { email, roles = [], permissions }) => {
	const secret = 'changeme';
	const name = email.split('@')[0];

	return cy.task('backendApiPost', {
		token: token,
		path:  '/api/users',
		data:  { name, nickname: name, email, roles, auth: { type: 'password', secret } },
	}).then((user) => {
		if (permissions) {
			cy.task('backendApiPut', {
				token: token,
				path:  `/api/users/${user.id}/permissions`,
				data:  permissions,
			});
		}
		cy.getToken(null, { identity: email, secret }).then((userToken) => {
			return cy.wrap({ id: user.id, email, secret, token: userToken }, { log: false });
		});
	});
});

/**
 * Creates a proxy host that forwards to the example site
 *
 * @param {string}  token
 * @param {object}  data   At least domain_names, anything else overrides the defaults
 */
Cypress.Commands.add('createProxyHost', (token, data) => {
	return cy.task('backendApiPost', {
		token: token,
		path:  '/api/nginx/proxy-hosts',
		data:  {
			forward_scheme: 'http',
			forward_host:   'examplesite',
			forward_port:   80,
			...data,
		},
	});
});

/**
 * Creates a custom certificate for a domain and uploads it
 *
 * @param {string}  token
 * @param {string}  domain
 * @returns {number} Certificate ID
 */
Cypress.Commands.add('createUploadedCertificate', (token, domain) => {
	const certFile = `${domain}.pem`;
	const keyFile = `${domain}-key.pem`;

	return cy.createCustomCerts({ domain, certFile, keyFile }).then(() => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/certificates',
			data:  { provider: 'other', nice_name: domain },
		}).then((cert) => {
			cy.task('backendApiPostFiles', {
				token: token,
				path:  `/api/nginx/certificates/${cert.id}/upload`,
				files: { certificate: certFile, certificate_key: keyFile },
			}).then(() => cy.wrap(cert.id));
		});
	});
});

/**
 * Sets what nginx serves for domains that have no host
 */
Cypress.Commands.add('setDefaultSite', (token, value, meta = {}) => {
	return cy.task('backendApiPut', {
		token: token,
		path:  '/api/settings/default-site',
		data:  { value, meta },
	});
});

/**
 * Requests a url from nginx until the response is the expected one, and yields it.
 *
 * nginx reloads are signalled and return immediately, so the old config can
 * still be served for a moment after an API change.
 *
 * @param {string|object}    request     A url, or the options of the curl task
 * @param {number|function}  expected    A status code, or a function given the response
 */
Cypress.Commands.add('waitForResponse', (request, expected) => {
	const options = typeof request === 'string' ? { url: request } : request;
	const matches = typeof expected === 'function' ? expected : (res) => res.status === expected;
	let last = null;

	return cy.waitUntil(() => cy.task('curl', options, { log: false }).then((res) => {
		last = res;
		return matches(res) ? res : false;
	}), {
		timeout:  15000,
		interval: 500,
		errorMsg: () => `Unexpected response from ${options.url}, the last one was: ${JSON.stringify(last)}`,
	});
});

/**
 * Opens the UI already logged in
 *
 * @param {string}  path
 * @param {object}  [auth]  { identity, secret }, defaults to the admin
 */
Cypress.Commands.add('visitAs', (path, auth) => {
	return cy.task('backendApiPost', {
		path: '/api/tokens',
		data: { identity: 'cypress@example.com', secret: 'changeme', ...auth },
	}).then(({ token, expires }) => {
		cy.visit(path, {
			onBeforeLoad: (win) => {
				win.localStorage.setItem('authentications', JSON.stringify([{ token, expires }]));
			},
		});
	});
});
