/// <reference types="cypress" />

// These need an instance that has no database yet, and leave it with one. Each
// tag has its own stack: ./test/scripts/test-ci.sh dbsetup-sqlite
describe('Database setup screen', { tags: '@isolated' }, () => {
	const expectFirstUserScreen = () => {
		cy.contains('h1', 'Welcome!');
		cy.task('backendApiGet', { path: '/api/' }).then((data) => {
			expect(data.setup).to.equal(false);
			expect(data.db_setup).to.equal(true);
		});
		// and the rest of the app works
		cy.get('#name').type('Cypress McGee');
		cy.get('#email').type('cypress@example.com');
		cy.get('#password').type('changeme');
		cy.get('button[type="submit"]').click();
		cy.contains('h2', 'Dashboard');
	};

	beforeEach(() => {
		cy.visit('/');
		cy.contains('h1', 'Set up your database');
	});

	it('Sets up SQLite', { tags: '@dbsetup-sqlite' }, () => {
		cy.get('input[name="driver"][value="sqlite"]').should('be.checked');
		cy.contains('button', 'Continue').click();
		expectFirstUserScreen();
	});

	it('Sets up PostgreSQL, after a mistake', { tags: '@dbsetup-postgres' }, () => {
		cy.get('input[name="driver"][value="postgres"]').check({ force: true });
		cy.contains('button', 'Continue').click();
		cy.contains('h1', 'Connect to your database');
		cy.get('#port').should('have.value', '5432');
		cy.get('#host').type('pgdb.internal');
		cy.get('#name').type('npm');
		cy.get('#username').type('npm');
		cy.get('#password').type('not-the-password');
		cy.contains('button', 'Continue').click();
		cy.get('.alert-danger').should('be.visible');

		cy.get('#password').clear().type('npmpass');
		cy.contains('button', 'Continue').click();
		expectFirstUserScreen();
	});
});
