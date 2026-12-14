class Unavailable(Exception):
    """An error with a safe, user-facing message."""


class Reauthenticate(Unavailable):
    pass
