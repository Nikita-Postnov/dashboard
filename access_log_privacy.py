"""Keep query strings (including signed MiniApp credentials) out of access logs."""
import logging


class QuerylessAccessFilter(logging.Filter):
    def filter(self, record):
        # Uvicorn emits (client, method, path_with_query, version, status).
        # Suppress unfamiliar formats rather than risk logging credentials.
        args = record.args
        if (record.msg != '%s - "%s %s HTTP/%s" %d'
                or not isinstance(args, tuple) or len(args) != 5
                or not isinstance(args[2], str)):
            return False
        client, method, target, version, status = args
        record.args = (client, method, target.partition("?")[0], version, status)
        return True


def install():
    logger = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, QuerylessAccessFilter) for f in logger.filters):
        logger.addFilter(QuerylessAccessFilter())
