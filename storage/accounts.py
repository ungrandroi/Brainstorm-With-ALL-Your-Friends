"""One database per local OS profile. Never store bearer material or raw email."""
import hashlib
import hmac
import secrets
import sqlite3


class Accounts:
    def __init__(self, root):
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.db = sqlite3.connect(root / "profiles.sqlite3")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS salt(id INTEGER PRIMARY KEY, value BLOB);
            CREATE TABLE IF NOT EXISTS links(
                provider TEXT PRIMARY KEY, mode TEXT NOT NULL, fingerprint TEXT NOT NULL,
                ref TEXT NOT NULL UNIQUE);
        """)
        with self.db:
            self.db.execute("INSERT OR IGNORE INTO salt VALUES(1, ?)", (secrets.token_bytes(32),))
        self.salt = self.db.execute("SELECT value FROM salt WHERE id=1").fetchone()[0]

    def fingerprint(self, provider, identity):
        data = "\0".join((provider, identity.mode, identity.subject))
        return hmac.new(self.salt, data.encode(), hashlib.sha256).hexdigest()

    def get(self, provider):
        return self.db.execute("SELECT ref, fingerprint FROM links WHERE provider=?",
                               (provider,)).fetchone()

    def bind(self, provider, identity):
        digest = self.fingerprint(provider, identity)
        old = self.get(provider)
        if old and old[1] == digest:
            return old[0]
        ref = secrets.token_hex(16)
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO links VALUES (?,?,?,?)",
                            (provider, identity.mode, digest, ref))
        return ref

    def forget(self, provider):
        with self.db:
            self.db.execute("DELETE FROM links WHERE provider=?", (provider,))

    def close(self):
        self.db.close()
