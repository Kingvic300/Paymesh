use litesvm::LiteSVM;

#[test]
fn program_loads() {
    let mut svm = LiteSVM::new();
    let bytes = include_bytes!(concat!(
        env!("CARGO_TARGET_TMPDIR"),
        "/../deploy/paymesh.so"
    ));
    svm.add_program(paymesh::id(), bytes).unwrap();

    let account = svm.get_account(&paymesh::id()).unwrap();
    assert!(account.executable);
}
