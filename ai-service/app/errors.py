class ServiceError(Exception):
    """An error the gateway sees as {"error": code, "message": message}. Never put document text in it."""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message
