package main

import "testing"

func TestPasswordFromEnv(t *testing.T) {
	tests := []struct {
		name      string
		flagValue string
		envValue  string
		want      string
	}{
		{name: "explicit flag wins over env", flagValue: "from-flag", envValue: "from-env", want: "from-flag"},
		{name: "env used when flag is empty", flagValue: "", envValue: "from-env", want: "from-env"},
		{name: "empty when neither is set", flagValue: "", envValue: "", want: ""},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			getenv := func(key string) string {
				if key == "SMTP_PASSWORD" {
					return tc.envValue
				}
				return "unexpected-key"
			}

			if got := passwordFromEnv(tc.flagValue, getenv); got != tc.want {
				t.Fatalf("passwordFromEnv(%q, env=%q) = %q, want %q", tc.flagValue, tc.envValue, got, tc.want)
			}
		})
	}
}
