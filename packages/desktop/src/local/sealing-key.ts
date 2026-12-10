/**
 * This computer's sealing keys (docs/design/local-first-chats.md 3.6): the
 * X25519 keypair other devices' messages are sealed to. The public half is
 * published at pairing and at every connect (the hub records it in
 * `local_device.public_key`); the private half lives in one file beside the
 * app's other secrets, wrapped by the OS keychain through the same cipher
 * (`keychainCipher` in host.ts), and in memory.
 *
 * Rotation: a new key is made every `ROTATE_AFTER_MS` (or on demand). The old
 * one is kept for `KEEP_PREVIOUS_MS` so a message sealed to it just before the
 * switch still opens (a queue row lives minutes and names the key it was sealed
 * to). After that it is deleted: a stolen old file opens nothing newer, and a
 * new key never opens what was sealed before it.
 */
import fs from "node:fs";
import path from "node:path";
import {
	generateSealingKey,
	type SealingKey,
} from "../../../../src/domain/sealed-box.ts";

export const ROTATE_AFTER_MS = 90 * 24 * 60 * 60_000;
export const KEEP_PREVIOUS_MS = 24 * 60 * 60_000;

type Cipher = {
	encrypt(plain: string): Promise<string>;
	decrypt(sealed: string): Promise<string>;
};
type Saved = {
	current: SealingKey & { createdAt: number };
	previous: (SealingKey & { retiredAt: number })[];
};

export class SealingKeys {
	private constructor(
		private saved: Saved,
		private readonly file: string,
		private readonly cipher: Cipher,
		private readonly now: () => number,
	) {}

	static async open(input: {
		readonly directory: string;
		readonly cipher: Cipher;
		readonly now?: () => number;
	}) {
		const now = input.now ?? Date.now;
		const file = path.join(input.directory, "sealing-keys.json");
		let saved: Saved | null = null;
		try {
			saved = JSON.parse(
				await input.cipher.decrypt(fs.readFileSync(file, "utf8")),
			) as Saved;
		} catch {
			// No file, or one the keychain cannot open: a new key. Messages sealed
			// to a lost key were short-lived queue rows and have expired.
			saved = null;
		}
		const keys = new SealingKeys(
			saved ?? (await SealingKeys.fresh(now())),
			file,
			input.cipher,
			now,
		);
		await keys.maintain();
		return keys;
	}

	private static async fresh(now: number): Promise<Saved> {
		return {
			current: { ...(await generateSealingKey()), createdAt: now },
			previous: [],
		};
	}

	private async persist() {
		fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
		const temporary = `${this.file}.${process.pid}.tmp`;
		fs.writeFileSync(
			temporary,
			await this.cipher.encrypt(JSON.stringify(this.saved)),
			{
				mode: 0o600,
			},
		);
		fs.renameSync(temporary, this.file);
	}

	/** Rotates a key that is due and forgets retired keys past their keep time. Called at launch. */
	async maintain() {
		const now = this.now();
		if (now - this.saved.current.createdAt >= ROTATE_AFTER_MS)
			await this.rotate();
		else {
			this.saved.previous = this.saved.previous.filter(
				(key) => now - key.retiredAt < KEEP_PREVIOUS_MS,
			);
			await this.persist();
		}
	}

	/** A new current key; the old one stays for the keep time. */
	async rotate() {
		const now = this.now();
		const { createdAt: _createdAt, ...retired } = this.saved.current;
		this.saved = {
			current: { ...(await generateSealingKey()), createdAt: now },
			previous: [
				{ ...retired, retiredAt: now },
				...this.saved.previous.filter(
					(key) => now - key.retiredAt < KEEP_PREVIOUS_MS,
				),
			],
		};
		await this.persist();
	}

	/** The public key to publish. */
	get publicKey() {
		return this.saved.current.publicKey;
	}

	/** Every key a queued message may be sealed to: the current one first. */
	keys(): SealingKey[] {
		return [this.saved.current, ...this.saved.previous].map((key) => ({
			publicKey: key.publicKey,
			private: key.private,
		}));
	}
}
