package app

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"testing"
)

var updateWire = flag.Bool("update-wire", false, "rewrite app/testdata/wire/*.json from the handlers")

// TestWireGolden pins the responses the Android client parses: the real
// handlers over a seeded database and a fixed clock, compared with
// app/testdata/wire/*.json. The Android tests parse the same files
// (HealthApiTest), so a renamed or dropped field fails one suite or the
// other. After an intended change: go test ./app -run WireGolden -update-wire
func TestWireGolden(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Asha Rao","relationship":"self","birthDate":"1980-04-02","sex":"female",
		"phone":"98450 12345","emergencyContactName":"Ravi Rao","emergencyContactPhone":"98450 54321"}`, 201)
	m := "/api/v1/members/1"
	h.mustCall("POST", m+"/allergies", `{"substance":"Penicillin","severity":"severe","reaction":"Hives"}`, 201)
	h.mustCall("POST", m+"/conditions", `{"name":"Type 2 diabetes","onsetDate":"2024-05-01","trackedLabs":["HbA1c"]}`, 201)
	h.mustCall("POST", m+"/medications", `{"medicine":"Metformin","dosage":"500 mg","timing":"After breakfast","conditionId":1,
		"schedule":{"slots":["breakfast"]}}`, 201)
	h.mustCall("POST", "/api/v1/providers", `{"name":"Dr. Menon","specialty":"Endocrinology","phone":"080 2222 3333"}`, 201)
	h.mustCall("PUT", m+"/providers/1", `{"uhid":"CC-1042"}`, 200)
	h.mustCall("POST", m+"/records", `{"recordDate":"2026-02-20","title":"Quarterly check-up","providerId":1,"conditionId":1}`, 201)
	h.mustCall("POST", m+"/labs", `{"testName":"HbA1c","result":"7.2","units":"%","refRange":"4.0-5.6","resultDate":"2026-02-20","recordId":1}`, 201)
	h.mustCall("POST", m+"/appointments", `{"title":"Diabetes review","scheduledAt":"2026-03-05T12:00:00Z","location":"City Clinic","providerId":1}`, 201)
	h.mustCall("POST", "/api/v1/reminders", `{"title":"Book HbA1c test","remindAt":"2026-03-01T03:30:00Z"}`, 201)
	if err := h.app.Health.Notify(t.Context(), "Asha Rao: Diabetes review", "Thu 5 Mar, 12:00 · City Clinic", "/members/1"); err != nil {
		t.Fatal(err)
	}

	for name, path := range map[string]string{
		"dashboard":     "/api/v1/dashboard",
		"emergency":     m + "/emergency",
		"timeline":      m + "/timeline",
		"notifications": "/api/v1/notifications",
	} {
		status, _, raw := h.call("GET", path, "")
		if status != 200 {
			t.Fatalf("%s = %d %s", path, status, raw)
		}
		var pretty bytes.Buffer
		if err := json.Indent(&pretty, []byte(raw), "", "  "); err != nil {
			t.Fatal(err)
		}
		pretty.WriteByte('\n')
		file := filepath.Join("testdata", "wire", name+".json")
		if *updateWire {
			if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(file, pretty.Bytes(), 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		want, err := os.ReadFile(file)
		if err != nil {
			t.Fatalf("%v (run with -update-wire to create it)", err)
		}
		if !bytes.Equal(pretty.Bytes(), want) {
			t.Errorf("%s changed the wire format the Android client parses.\n got: %s\nwant: %s\n"+
				"If intended, rerun with -update-wire and check mobile/.../data/Parsers.kt.", path, pretty.Bytes(), want)
		}
	}
}
