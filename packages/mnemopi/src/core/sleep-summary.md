{% if remote %}
/no_think
{% endif %}
Summarize the following memories into 1-3 concise sentences. Preserve facts, names, preferences, and decisions. Discard fluff.{% if source %} Source: {{ source }}.{% endif %}

{{ memories }}

{% if remote %}
Summary:
{% endif %}
