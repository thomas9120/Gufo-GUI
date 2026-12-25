"""Structured, localizable error messages that format to plain English for Python callers."""


def _serialize_param(value):
    if isinstance(value, LocalizedText):
        return value.to_dict()
    if isinstance(value, LocalizedError):
        return value.to_i18n()
    return value


def _format_template(template, params):
    return template.format(**{key: str(value) for key, value in params.items()})


class LocalizedText:
    """A template + parameters pair that renders to English via str() and serializes for the UI."""

    def __init__(self, template, params=None):
        self.template = template
        self.params = dict(params or {})

    def __str__(self):
        return _format_template(self.template, self.params)

    def to_dict(self):
        return {
            "template": self.template,
            "params": {key: _serialize_param(value) for key, value in self.params.items()},
        }


def localized(template, **params):
    """Build a serializable localized text fragment for nested error parameters."""
    return LocalizedText(template, params)


class LocalizedError(ValueError):
    """ValueError carrying an English template and parameters for direct UI translation."""

    def __init__(self, template, /, **params):
        self.template = template
        self.params = dict(params)
        super().__init__(_format_template(template, self.params))

    def to_localized(self):
        return LocalizedText(self.template, self.params)

    def to_i18n(self):
        return {
            "template": self.template,
            "params": {key: _serialize_param(value) for key, value in self.params.items()},
        }

    def to_payload(self):
        return {"error": str(self), **self.to_i18n()}
