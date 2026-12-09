from pwdlib import PasswordHash

# Initialize Argon2-based password hashing using recommended settings
_password_hash = PasswordHash.recommended()


def get_password_hash(password: str) -> str:
    """Hash a plaintext password using Argon2."""
    return _password_hash.hash(password)


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verify a plaintext password against its Argon2 hash."""
    return _password_hash.verify(plain_password, hashed_password)

