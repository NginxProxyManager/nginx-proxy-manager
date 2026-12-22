import * as api from "./base";

export interface DatabaseSetup {
	driver: "sqlite" | "mysql" | "postgres";
	host?: string;
	port?: number;
	username?: string;
	password?: string;
	name?: string;
}

export async function setupDatabase(data: DatabaseSetup): Promise<boolean> {
	return await api.post({
		url: "/setup/database",
		data,
		noAuth: true,
	});
}
