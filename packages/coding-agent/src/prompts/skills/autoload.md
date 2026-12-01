{% for skill in skills %}
{{skill.body}}

---

Skill: {{skill.filePath}}

{% endfor %}
{% if userArgs %}
User: {{userArgs}}
{% endif %}
