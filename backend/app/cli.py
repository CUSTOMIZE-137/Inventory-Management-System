import argparse
import asyncio
from getpass import getpass
from sqlalchemy import select

from app.db import get_engine, get_sessionmaker
from app.models import User, UserRole
from app.security import hash_password


def _prompt_non_empty(label: str) -> str:
    value = input(f"{label}: ").strip()
    if not value:
        raise ValueError(f"{label} cannot be empty")
    return value


def _prompt_password() -> str:
    secret = getpass("Password (minimum 8 characters): ")
    if len(secret) < 8:
        raise ValueError("Password must contain at least 8 characters")
    confirm = getpass("Confirm password: ")
    if secret != confirm:
        raise ValueError("Passwords do not match")
    return secret


async def create_user_account(
    *,
    email: str,
    full_name: str,
    role: UserRole,
    password: str | None = None,
    update_existing: bool = False,
) -> User:
    normalized_email = email.strip().lower()
    normalized_name = full_name.strip()
    if not normalized_name:
        raise ValueError("Full name cannot be empty")
    if "@" not in normalized_email or " " in normalized_email:
        raise ValueError("Please provide a valid email address")

    secret = password if password is not None else _prompt_password()
    if len(secret) < 8:
        raise ValueError("Password must contain at least 8 characters")

    session_factory = get_sessionmaker()
    try:
        async with session_factory() as session:
            async with session.begin():
                existing = await session.scalar(
                    select(User).where(User.email == normalized_email)
                )
                if existing is not None:
                    if not update_existing:
                        raise ValueError(
                            f"An account with email '{normalized_email}' already exists"
                        )
                    existing.full_name = normalized_name
                    existing.hashed_password = hash_password(secret)
                    existing.role = role
                    existing.is_active = True
                    await session.flush()
                    return existing
                user = User(
                    full_name=normalized_name,
                    email=normalized_email,
                    hashed_password=hash_password(secret),
                    role=role,
                    is_active=True,
                )
                session.add(user)
                await session.flush()
                return user
    finally:
        await get_engine().dispose()


async def create_superuser(
    *,
    email: str,
    full_name: str,
    password: str | None = None,
    update_existing: bool = False,
) -> User:
    """Create (or update when update_existing=True) an active ADMIN superuser account."""
    return await create_user_account(
        email=email,
        full_name=full_name,
        role=UserRole.ADMIN,
        password=password,
        update_existing=update_existing,
    )


async def reset_user_password(
    *,
    email: str,
    password: str | None = None,
    activate: bool = True,
    promote_admin: bool = False,
) -> User:
    """Reset the password for an existing user account and optionally reactivate/promote it."""
    normalized_email = email.strip().lower()
    if "@" not in normalized_email or " " in normalized_email:
        raise ValueError("Please provide a valid email address")

    secret = password if password is not None else _prompt_password()
    if len(secret) < 8:
        raise ValueError("Password must contain at least 8 characters")

    session_factory = get_sessionmaker()
    try:
        async with session_factory() as session:
            async with session.begin():
                user = await session.scalar(
                    select(User).where(User.email == normalized_email)
                )
                if user is None:
                    raise ValueError(
                        f"No account found with email '{normalized_email}'"
                    )
                user.hashed_password = hash_password(secret)
                if activate:
                    user.is_active = True
                if promote_admin:
                    user.role = UserRole.ADMIN
                await session.flush()
                return user
    finally:
        await get_engine().dispose()


async def list_users() -> list[User]:
    """Return all user accounts in the configured database ordered by email."""
    session_factory = get_sessionmaker()
    try:
        async with session_factory() as session:
            return list(await session.scalars(select(User).order_by(User.email)))
    finally:
        await get_engine().dispose()


def main() -> None:
    parser = argparse.ArgumentParser(description="MukisaIMS CLI")
    commands = parser.add_subparsers(dest="command", required=True)

    superuser_parser = commands.add_parser(
        "create-superuser",
        help="Create an administrator (ADMIN) superuser account (interactive if flags are omitted)",
    )
    superuser_parser.add_argument("--email", required=False, help="Administrator email address")
    superuser_parser.add_argument("--name", required=False, help="Administrator full name")
    superuser_parser.add_argument(
        "--password",
        required=False,
        help="Password (omit to enter securely via interactive prompt)",
    )
    superuser_parser.add_argument(
        "--update-existing",
        action="store_true",
        help="If the email already exists, reset its password, ensure ADMIN role, and reactivate it",
    )

    user_parser = commands.add_parser("create-user", help="Create a new user account")
    user_parser.add_argument("--email", required=False, help="User email address")
    user_parser.add_argument("--name", required=False, help="User full name")
    user_parser.add_argument("--role", required=True, choices=[r.value for r in UserRole])
    user_parser.add_argument(
        "--password",
        required=False,
        help="Password (omit to enter securely via interactive prompt)",
    )

    reset_parser = commands.add_parser(
        "reset-password",
        help="Reset the password for an existing user account",
    )
    reset_parser.add_argument("--email", required=False, help="Account email address")
    reset_parser.add_argument(
        "--password",
        required=False,
        help="New password (omit to enter securely via interactive prompt)",
    )
    reset_parser.add_argument(
        "--no-activate",
        action="store_true",
        help="Do not automatically reactivate the account if it is currently inactive",
    )
    reset_parser.add_argument(
        "--promote-admin",
        action="store_true",
        help="Ensure the account has the ADMIN role",
    )

    commands.add_parser("list-users", help="List existing user accounts in the target database")

    args = parser.parse_args()
    if args.command == "create-superuser":
        full_name = args.name or _prompt_non_empty("Full name")
        email = args.email or _prompt_non_empty("Email address")
        user = asyncio.run(
            create_superuser(
                email=email,
                full_name=full_name,
                password=args.password,
                update_existing=args.update_existing,
            )
        )
        action = "Provisioned/updated" if args.update_existing else "Created"
        print(f"{action} ADMIN superuser: {user.full_name} <{user.email}>")
    elif args.command == "create-user":
        full_name = args.name or _prompt_non_empty("Full name")
        email = args.email or _prompt_non_empty("Email address")
        user = asyncio.run(
            create_user_account(
                email=email,
                full_name=full_name,
                role=UserRole(args.role),
                password=args.password,
            )
        )
        print(f"Created {user.role.value} user: {user.full_name} <{user.email}>")
    elif args.command == "reset-password":
        email = args.email or _prompt_non_empty("Email address")
        user = asyncio.run(
            reset_user_password(
                email=email,
                password=args.password,
                activate=not args.no_activate,
                promote_admin=args.promote_admin,
            )
        )
        status_label = "active" if user.is_active else "inactive"
        print(f"Updated credentials for {user.role.value} ({status_label}): {user.full_name} <{user.email}>")
    elif args.command == "list-users":
        users = asyncio.run(list_users())
        if not users:
            print("No users found in the target database.")
        else:
            for user in users:
                status_label = "active" if user.is_active else "inactive"
                print(f"{user.email} | {user.role.value} | {status_label} | {user.full_name}")


if __name__ == "__main__":
    main()
