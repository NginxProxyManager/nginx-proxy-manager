/// <reference types="cypress" />

describe('Setup and login', () => {
	const admin = { name: 'Cypress McGee', email: 'cypress@example.com', password: 'changeme' };

	const fillLogin = (email, password) => {
		cy.get('input[name="email"]').clear().type(email);
		cy.get('input[name="password"]').clear().type(password);
		cy.contains('button', 'Sign in').click();
	};

	it('Creates the first admin', () => {
		cy.resetUsers();
		cy.visit('/');
		cy.contains('h1', 'Welcome!');
		cy.get('#name').type(admin.name);
		cy.get('#email').type(admin.email);
		cy.get('#password').type(admin.password);
		cy.get('button[type="submit"]').click();

		cy.contains('h2', 'Dashboard');
		cy.contains('Administrator');
	});

	it('Refuses a wrong password, then logs in and out', () => {
		cy.visit('/');
		cy.contains('Login to your account');
		fillLogin(admin.email, 'not-the-password');
		cy.contains('.alert', 'Invalid email or password');

		fillLogin(admin.email, admin.password);
		cy.contains('h2', 'Dashboard');

		// Still logged in after a reload
		cy.reload();
		cy.contains('h2', 'Dashboard');

		cy.get('[aria-label="Open user menu"]').click();
		cy.contains('.dropdown-item', 'Logout').click();
		cy.contains('Login to your account');
		cy.reload();
		cy.contains('Login to your account');
	});

	it('Asks for a code when two-factor authentication is on', () => {
		cy.getToken().then((token) => {
			cy.createUser(token, { email: 'ui-twofactor@example.com' }).then((user) => {
				cy.task('backendApiPost', { token: user.token, path: '/api/users/me/2fa' }).then(({ secret }) => {
					cy.task('totp', secret).then((code) => {
						cy.task('backendApiPost', { token: user.token, path: '/api/users/me/2fa/enable', data: { code } });
					});

					cy.visit('/');
					fillLogin(user.email, user.secret);
					cy.contains('Two-Factor Authentication');

					cy.task('totp', secret).then((code) => {
						cy.get('input[name="code"]').type(code === '000000' ? '111111' : '000000');
						cy.contains('button', 'Verify').click();
						cy.get('.alert').should('be.visible');

						cy.get('input[name="code"]').clear().type(code);
						cy.contains('button', 'Verify').click();
						cy.contains('h2', 'Dashboard');
					});
				});
			});
		});
	});
});
