import { expect, it } from "vitest";
import { forgetAppImageMount } from "./app-image-env.ts";

const MOUNT = "/tmp/.mount_ytimesAbC123";

it("takes the AppImage's own folders out of what the app's programs inherit", () => {
	const env: NodeJS.ProcessEnv = {
		APPIMAGE: "/home/ada/ytimesy.AppImage",
		APPDIR: MOUNT,
		ARGV0: "ytimesy.AppImage",
		OWD: "/home/ada",
		PATH: `${MOUNT}:${MOUNT}/usr/sbin:/home/ada/bin:/usr/bin`,
		LD_LIBRARY_PATH: `${MOUNT}/usr/lib:`,
		XDG_DATA_DIRS: `${MOUNT}/usr/share/:/usr/share/gnome/:/usr/share/`,
		GSETTINGS_SCHEMA_DIR: `${MOUNT}/usr/share/glib-2.0/schemas`,
		HOME: "/home/ada",
	};
	forgetAppImageMount(env, `${MOUNT}/ytimesy-desktop`);
	expect(env).toEqual({
		// The updater replaces this file.
		APPIMAGE: "/home/ada/ytimesy.AppImage",
		PATH: "/home/ada/bin:/usr/bin",
		XDG_DATA_DIRS: "/usr/share/gnome/:/usr/share/",
		HOME: "/home/ada",
	});
});

it("keeps the person's own library folders, and one whose name only begins like the mount", () => {
	const env: NodeJS.ProcessEnv = {
		APPDIR: `${MOUNT}/`,
		LD_LIBRARY_PATH: `${MOUNT}/usr/lib:/opt/cuda/lib:${MOUNT}-other/lib`,
	};
	forgetAppImageMount(env, `${MOUNT}/ytimesy-desktop`);
	expect(env).toEqual({
		LD_LIBRARY_PATH: `/opt/cuda/lib:${MOUNT}-other/lib`,
	});
});

it("does so for an extracted AppImage, whose launcher does not name its folder", () => {
	const env: NodeJS.ProcessEnv = {
		PATH: "/home/ada/squashfs-root:/usr/bin",
		LD_LIBRARY_PATH: "/home/ada/squashfs-root/usr/lib",
	};
	forgetAppImageMount(env, "/home/ada/squashfs-root/ytimesy-desktop");
	expect(env).toEqual({ PATH: "/usr/bin" });
});

it("changes nothing outside an AppImage", () => {
	const env: NodeJS.ProcessEnv = {
		PATH: "/usr/bin",
		LD_LIBRARY_PATH: "/opt/cuda/lib",
		OWD: "/x",
	};
	forgetAppImageMount(env, "/opt/ytimesy/ytimesy-desktop");
	expect(env).toEqual({
		PATH: "/usr/bin",
		LD_LIBRARY_PATH: "/opt/cuda/lib",
		OWD: "/x",
	});
});
